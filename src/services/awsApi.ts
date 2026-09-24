import { toast } from "sonner";
import { firebaseService } from "./firebaseService";

export interface GroupData {
  [custId: string]: {
    [date: string]: [string, number][];
  };
}

// Interfaces for other data types remain the same
export interface NursesData { /* ... */ }
export interface RoomsData { /* ... */ }

export class AwsApiService {
  private baseUrl: string;
  private userId: string | null = null;

  // Session-scoped cache: historical sip data never changes, so we only
  // re-fetch today's slice on the polling interval instead of the full history.
  private consumptionCache = new Map<string, { data: ConsumptionData; fetchedAt: number }>();
  private readonly CACHE_TTL_MS = 30 * 60 * 1000; // 30 min

  constructor(userId: string | null = null) {
    this.baseUrl =
      "https://ajtwnkl2yb.execute-api.us-east-2.amazonaws.com/test/sponge";
    this.userId = userId;
  }

  setUserId(userId: string | null) {
    this.userId = userId;
  }

  // -------------------------------
  // Core API Request Helper (Fully Implemented)
  // -------------------------------
  public async makeRequest<T>(params: Record<string, string>): Promise<T> {
    try {
      // Enc=2: the API encrypts at rest with a per-user key and returns plain
      // values to the signed-in caller, whose Firebase ID token it verifies.
      const queryParams = new URLSearchParams({ ...params, Enc: "2" }).toString();
      const url = `${this.baseUrl}?${queryParams}`;

      const token = await firebaseService.getIdToken();
      const response = await fetch(url, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);

      if (!response.ok) {
        const errorText = await response.text();
        console.error(`AWS API request failed: ${response.status} - ${errorText}`);
        throw new Error(`API request failed with status ${response.status}`);
      }

      return response.json() as Promise<T>;
    } catch (error) {
      console.error("API request failed:", error);
      toast.error("Failed to fetch data from API");
      throw error;
    }
  }

  // -------------------------------
  // 🧩 BATCH DECRYPT HELPER
  // -------------------------------
  /**
   * Makes a single POST request to the server function to decrypt an array of values.
   * Values that aren't legacy ciphertext (the API now returns plain numbers)
   * pass straight through without a round trip.
   */
  private async decryptBatchServerSide(values: string[]): Promise<(string | null)[]> {
    const encryptedValues = values.filter((v) => typeof v === "string" && v.includes("^"));
    if (encryptedValues.length === 0) return values.map((v) => (v == null ? null : String(v)));
    const decrypted = await this.decryptLegacyBatch(encryptedValues);
    let next = 0;
    return values.map((v) => (typeof v === "string" && v.includes("^") ? decrypted[next++] : v == null ? null : String(v)));
  }

  /** Legacy shared-key values only; remove with the /decrypt-group-data function. */
  private async decryptLegacyBatch(encryptedValues: string[]): Promise<(string | null)[]> {
    try {
      const res = await fetch("/decrypt-group-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: encryptedValues }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        console.error("Server batch decryption failed:", res.status, errorText);
        throw new Error(`Batch Decryption failed with status ${res.status}`);
      }

      const json = await res.json();

      if (!json || !json.success || !Array.isArray(json.decrypted)) {
        console.error("Batch decryption returned invalid structure:", json);
        throw new Error(json?.error || "Server decryption failed");
      }

      return json.decrypted as (string | null)[];
    } catch (err) {
      console.error("Batch decryption request failed:", err);
      // Return nulls for all values if the entire batch request fails
      return encryptedValues.map(() => null); 
    }
  }

  // -------------------------------
  // Group data with server decryption (Rewritten for Order)
  // -------------------------------
  async getAllLinks(): Promise<{ parentCustId: string; parentName: string; childCustId: string; childName: string }[]> {
    try {
      return await this.makeRequest({ Type: 'getalllinks' });
    } catch (error) {
      console.error("Failed to get all links:", error);
      return [];
    }
  }

  async getAllUsers(): Promise<{ CustID: string; Name: string; role: 'user' | 'nurse' | 'admin' }[]> {
    try {
      return await this.makeRequest({ Type: 'getallusers' });
    } catch (error) {
      console.error("Failed to get all users:", error);
      return [];
    }
  }

  async setUserRole(custId: string, role: 'user' | 'nurse' | 'admin'): Promise<any> {
    try {
      const params: Record<string, string> = { Type: 'setuserrole', CustID: custId, Role: role };
      if (this.userId) params.RequesterID = this.userId;
      return await this.makeRequest(params);
    } catch (error) {
      console.error("Failed to set user role:", error);
      throw error;
    }
  }

  async getUserRole(custId: string): Promise<{ CustID: string; role: 'user' | 'nurse' | 'admin' }> {
    try {
      const params = { Type: 'getuserrole', CustID: custId };
      return await this.makeRequest(params);
    } catch (error) {
      console.error("Failed to get user role:", error);
      return { CustID: custId, role: 'user' };
    }
  }

  async getDependents(custId: string): Promise<{ CustID: string; Name: string }[]> {
    try {
      const params = { Type: 'getdependents', CustID: custId };
      const result = await this.makeRequest<{ dependents: { CustID: string; Name: string }[] }>(params);
      return result.dependents ?? [];
    } catch (error) {
      console.error("Failed to get dependents:", error);
      return [];
    }
  }

  async addDependent(parentId: string, childId: string): Promise<any> {
    try {
      const params = { Type: 'adddependent', ParentID: parentId, ChildID: childId, RequesterID: parentId };
      return await this.makeRequest(params);
    } catch (error) {
      console.error("Failed to add dependent:", error);
      throw error;
    }
  }

  async removeDependent(parentId: string, childId: string): Promise<any> {
    try {
      const params = { Type: 'removedependent', ParentID: parentId, ChildID: childId, RequesterID: parentId };
      return await this.makeRequest(params);
    } catch (error) {
      console.error("Failed to remove dependent:", error);
      throw error;
    }
  }

  async getGroupDailyTotals(groupName: string): Promise<GroupData> {
    try {
      const params: Record<string, string> = { Type: 'getgroupdailytotals', GroupName: groupName };
      if (this.userId) params.RequesterID = this.userId;

      // Returns { custId: { date: encrypted_total_string } }
      const raw = await this.makeRequest<Record<string, Record<string, string>>>(params);

      // Collect all encrypted values in order for batch decryption
      type Entry = { custId: string; date: string };
      const order: Entry[] = [];
      const encryptedValues: string[] = [];

      for (const custId in raw) {
        for (const date in raw[custId]) {
          const val = raw[custId][date];
          order.push({ custId, date });
          encryptedValues.push(val);
        }
      }

      const decrypted = await this.decryptBatchServerSide(encryptedValues);

      // Rebuild as GroupData (one [id, value] tuple per date)
      const result: GroupData = {};
      order.forEach(({ custId, date }, i) => {
        const utcDate = `${date}T00:00:00.000Z`;
        if (!result[custId]) result[custId] = {};
        const raw = decrypted[i];
        const num = raw !== null ? parseFloat(raw) : 0;
        result[custId][utcDate] = [['total', isNaN(num) ? 0 : num]];
      });

      return result;
    } catch (error) {
      console.error("Failed to get group daily totals:", error);
      toast.error("Failed to get group data");
      return {};
    }
  }

  async getGroupData(groupName: string): Promise<GroupData> {
    console.log("--- DEBUG: 1. getGroupData STARTED ---");
    console.log("Group Name:", groupName);
    try {
      const params: Record<string, string> = { Type: "getgroupdata", GroupName: groupName };
      if (this.userId) params.RequesterID = this.userId;
      console.log("--- DEBUG: 2. Calling makeRequest to AWS API ---");
      const encryptedGroupData = await this.makeRequest<GroupData>(params);
      console.log("--- DEBUG: 3. makeRequest SUCCEEDED ---");

      // --- BATCHING SETUP ---
      const orderedEntryMap = new Map<number, { 
          path: [string, string, string], // [custId, date, id]
          type: 'encrypted' | 'plain', 
          value: string | number | null 
      }>();
      const batchValues: string[] = [];
      let index = 0; // The shared index for ordering

      // 1. ITERATE AND COLLECT ALL ENCRYPTED VALUES (Preserving Order)
      for (const custId in encryptedGroupData) {
        for (const date in encryptedGroupData[custId]) {
          const entries = encryptedGroupData[custId][date];

          entries.forEach(([id, val]) => {
            const path: [string, string, string] = [custId, date, id];
            
            // Handle null/undefined values
            if (val === null || val === undefined) {
                orderedEntryMap.set(index, { path, type: 'plain', value: 0 });
            } else {
                const stringVal = val.toString();

                // Check for plain number or unencrypted string
                if (typeof val === "number" || !stringVal.includes('^')) {
                    const num = parseFloat(stringVal);
                    orderedEntryMap.set(index, { path, type: 'plain', value: isNaN(num) ? 0 : num });
                } else {
                    // Collect encrypted value, map its position, and add to sequential batch array
                    orderedEntryMap.set(index, { path, type: 'encrypted', value: stringVal });
                    batchValues.push(stringVal);
                }
            }
            index++;
          });
        }
      }

      // 2. RUN BATCH DECRYPTION (ONE REQUEST)
      const decryptedResults = await this.decryptBatchServerSide(batchValues);

      // 3. RECONSTRUCT THE FINAL DATA STRUCTURE (Guaranteed Order)
      const finalGroupData: GroupData = {};
      let decryptedIndex = 0;

      for (let i = 0; i < orderedEntryMap.size; i++) {
          const entry = orderedEntryMap.get(i)!;
          
          // --- UTC TIME ZONE FIX APPLIED HERE ---
          // 1. Get the original date string (e.g., "2025-03-08")
          const [custId, dateStr, id] = entry.path;
          
          // 2. Create a UTC-safe key (e.g., "2025-03-08T00:00:00.000Z")
          // This forces downstream code to interpret the date as UTC, not local.
          const utcDateKey = `${dateStr}T00:00:00.000Z`;
          // --- END FIX ---
          
          let finalValue: number;

          // Ensure the customer and date structures exist using the NEW UTC key
          if (!finalGroupData[custId]) finalGroupData[custId] = {};
          if (!finalGroupData[custId][utcDateKey]) finalGroupData[custId][utcDateKey] = [];

          if (entry.type === 'plain') {
              // Use the plain value directly
              finalValue = entry.value as number;
          } else { // type === 'encrypted'
              // Retrieve the result from the decrypted array in sequential order
              const decryptedVal = decryptedResults[decryptedIndex];
              decryptedIndex++; // Move to the next server result

              if (decryptedVal === null) {
                  finalValue = 0;
              } 
              // Sanity check: ensure the decrypted string is clean
              else if (decryptedVal.includes('^')) {
                  console.error(`Decryption failed integrity check for ID: ${id}. Setting to 0.`);
                  finalValue = 0;
              } 
              else {
                  // Convert to number
                  const num = parseFloat(decryptedVal);
                  finalValue = isNaN(num) ? 0 : num;
              }
          }

          // Add the final [id, value] tuple to the correct array position
          finalGroupData[custId][utcDateKey].push([id, finalValue]);
      }

      return finalGroupData;
    } catch (error) {
      console.error("--- DEBUG: getGroupData CRASHED ---", error);
      console.error("Failed to get group data:", error);
      toast.error("Failed to get group data");
      return {};
    }
  }

  // -------------------------------
  // Other endpoints (Fully Implemented)
  // -------------------------------
  async getUserGroup(): Promise<string> {
    if (!this.userId) {
      toast.error("User ID not set");
      return "";
    }

    try {
      const params = { Type: 'getusergroup', CustID: this.userId };
      const response = await this.makeRequest<{ Groups: string[] }>(params);
      return response.Groups[0] || "";
    } catch (error) {
      console.error("Failed to get user group:", error);
      return "";
    }
  }
  async getNurses(groupName: string): Promise<NursesData> {
    try {
      const params = { Type: 'getNurseByGroup', GroupName: groupName };
      return await this.makeRequest<NursesData>(params);
    } catch (error) {
      console.error("Failed to get nurses:", error);
      return {};
    }
  }
  async getRooms(groupName: string): Promise<RoomsData> {
    try {
      const params = { Type: 'getRoomByGroup', GroupName: groupName };
      return await this.makeRequest<RoomsData>(params);
    } catch (error) {
      console.error("Failed to get rooms:", error);
      return {};
    }
  }
  async getNames(groupName: string): Promise<Record<string, string>> {
    try {
      const params = { Type: 'getNamesByGroup', GroupName: groupName };
      return await this.makeRequest<Record<string, string>>(params);
    } catch (error) {
      console.error("Failed to get names:", error);
      return {};
    }
  }
  async newCustID(): Promise<string> {
    try {
      const params = { Type: 'newcustid' };
      return await this.makeRequest<string>(params);
    } catch (error) {
      console.error("Failed to get new customer ID:", error);
      throw error;
    }
  }
  async createUser(params: Record<string, string>): Promise<any> {
    try {
      return await this.makeRequest(params);
    } catch (error) {
      console.error("Failed to create user:", error);
      throw error;
    }
  }
  async updateNurse(params: Record<string, string>): Promise<any> {
    try {
      return await this.makeRequest(params);
    } catch (error) {
      console.error("Failed to update nurse:", error);
      throw error;
    }
  }
  async updateUserNurse(params: Record<string, string>): Promise<any> {
    try {
      return await this.makeRequest(params);
    } catch (error) {
      console.error("Failed to update user nurse:", error);
      throw error;
    }
  }

  // -------------------------------
  // Individual User Endpoints
  // -------------------------------

  async getUserProfile(custId: string): Promise<any[]> {
    try {
      const params = { Type: 'readuser', CustID: custId };
      return await this.makeRequest<any[]>(params);
    } catch (error) {
      console.error("Failed to get user profile:", error);
      return [];
    }
  }

  async getStreak(custId: string): Promise<number> {
    try {
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const params = { Type: 'getstreak', CustID: custId, Date: today };
      const result = await this.makeRequest<string[]>(params);
      return parseInt(result[0]) || 0;
    } catch (error) {
      console.error("Failed to get streak:", error);
      return 0;
    }
  }

  async getGoal(custId: string): Promise<number> {
    try {
      const params = { Type: 'getGoal', CustID: custId };
      const result = await this.makeRequest<any>(params);
      if (Array.isArray(result)) return parseInt(result[0]) || 60;
      if (typeof result === 'object' && result !== null) return parseInt(Object.values(result)[0] as string) || 60;
      return parseInt(result) || 60;
    } catch (error) {
      console.error("Failed to get goal:", error);
      return 60;
    }
  }

  async getRetention(custId: string): Promise<any> {
    try {
      const params = { Type: 'getuserretention', CustID: custId };
      return await this.makeRequest<any>(params);
    } catch (error) {
      console.error("Failed to get retention:", error);
      return {};
    }
  }

  async getAllConsumption(custId: string): Promise<ConsumptionData> {
    const cached = this.consumptionCache.get(custId);
    if (cached && Date.now() - cached.fetchedAt < this.CACHE_TTL_MS) {
      return cached.data;
    }
    try {
      const params = { Type: 'getconsumptionall', CustID: custId };
      const encrypted = await this.makeRequest<ConsumptionData>(params);
      const data = await this.decryptConsumptionData(encrypted);
      this.consumptionCache.set(custId, { data, fetchedAt: Date.now() });
      return data;
    } catch (error) {
      console.error("Failed to get all consumption:", error);
      return cached?.data ?? {};
    }
  }

  // Fetch only today's sips, decrypt them, merge into the cached history, and
  // return the merged dataset. Called by the polling interval so we avoid
  // re-decrypting months of immutable historical data every 5 minutes.
  async refreshTodayInCache(custId: string): Promise<ConsumptionData> {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    try {
      const params = { Type: 'getconsumptiondaynew', CustID: custId, Date: today };
      const encrypted = await this.makeRequest<ConsumptionData>(params);
      const todayData = await this.decryptConsumptionData(encrypted);

      const cached = this.consumptionCache.get(custId);
      const base: ConsumptionData = cached ? { ...cached.data } : {};

      // Replace any stale today entry (key may be bare date or ISO string)
      delete base[today];
      delete base[`${today}T00:00:00.000Z`];
      Object.assign(base, todayData);

      this.consumptionCache.set(custId, { data: base, fetchedAt: cached?.fetchedAt ?? Date.now() });
      return base;
    } catch (error) {
      console.error("Failed to refresh today consumption:", error);
      return this.consumptionCache.get(custId)?.data ?? {};
    }
  }

  async getTodayConsumption(custId: string): Promise<ConsumptionData> {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    try {
      const params = { Type: 'getconsumptiondaynew', CustID: custId, Date: today };
      const encrypted = await this.makeRequest<ConsumptionData>(params);
      return await this.decryptConsumptionData(encrypted);
    } catch (error) {
      console.error("Failed to get today consumption:", error);
      return {};
    }
  }

  // Fetch today's data for multiple dependents and decrypt in a single batch
  // request to Cloudflare instead of one POST per person.
  async getDependentsTodaySummary(
    custIds: string[]
  ): Promise<Record<string, { todayOz: number }>> {
    if (custIds.length === 0) return {};

    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    // Fetch all raw (encrypted) today data in parallel from Lambda
    const rawResults = await Promise.all(
      custIds.map(id =>
        this.makeRequest<ConsumptionData>({ Type: 'getconsumptiondaynew', CustID: id, Date: today })
          .catch(() => ({} as ConsumptionData))
      )
    );

    // Collect every encrypted value across all dependents into one flat array
    type Slot = { custIdx: number; date: string; entryIdx: number; field: number };
    const encryptedValues: string[] = [];
    const slotMap: Slot[] = [];

    rawResults.forEach((raw, custIdx) => {
      for (const date in raw) {
        raw[date].forEach((entry: any[], entryIdx: number) => {
          for (let field = 1; field < entry.length; field++) {
            const val = entry[field];
            if (typeof val === 'string' && val.includes('^')) {
              slotMap.push({ custIdx, date, entryIdx, field });
              encryptedValues.push(val);
            }
          }
        });
      }
    });

    // One single POST to Cloudflare for all dependents
    const decrypted = await this.decryptBatchServerSide(encryptedValues);

    // Write decrypted values back into cloned raw results
    const results: ConsumptionData[] = rawResults.map(r => JSON.parse(JSON.stringify(r)));
    decrypted.forEach((val, i) => {
      const { custIdx, date, entryIdx, field } = slotMap[i];
      const num = val !== null ? parseFloat(val) : 0;
      results[custIdx][date][entryIdx][field] = isNaN(num) ? 0 : num;
    });

    // Extract today's total for each custId
    const summary: Record<string, { todayOz: number }> = {};
    custIds.forEach((id, custIdx) => {
      const data = results[custIdx];
      const todayEntries = data[today] ?? data[`${today}T00:00:00.000Z`] ?? [];
      const totalEntry = (todayEntries as any[][]).find(e => e[0] === '-1' || e[0] === -1);
      summary[id] = { todayOz: totalEntry ? Number(totalEntry[1]) : 0 };
    });

    return summary;
  }

  async getMonthConsumption(custId: string, month: string): Promise<ConsumptionData> {
    try {
      const params = { Type: 'getconsumptionmonth', CustID: custId, Date: month };
      const encrypted = await this.makeRequest<ConsumptionData>(params);
      return await this.decryptConsumptionData(encrypted);
    } catch (error) {
      console.error("Failed to get month consumption:", error);
      return {};
    }
  }

  async getFilteredDates(custId: string, dateOne: string, dateTwo: string): Promise<ConsumptionData> {
    try {
      const params = { Type: 'getfiltereddates', CustID: custId, DateOne: dateOne, DateTwo: dateTwo };
      const encrypted = await this.makeRequest<ConsumptionData>(params);
      return await this.decryptConsumptionData(encrypted);
    } catch (error) {
      console.error("Failed to get filtered dates:", error);
      return {};
    }
  }

  private async decryptConsumptionData(data: ConsumptionData): Promise<ConsumptionData> {
    const encryptedValues: string[] = [];
    const entryMap: { date: string; entryIdx: number; field: number }[] = [];

    for (const date in data) {
      const entries = data[date];
      entries.forEach((entry, entryIdx) => {
        for (let field = 1; field < entry.length; field++) {
          const val = entry[field];
          if (typeof val === 'string' && val.includes('^')) {
            entryMap.push({ date, entryIdx, field });
            encryptedValues.push(val);
          }
        }
      });
    }

    if (encryptedValues.length === 0) return data;

    const decrypted = await this.decryptBatchServerSide(encryptedValues);
    const result: ConsumptionData = JSON.parse(JSON.stringify(data));

    decrypted.forEach((val, i) => {
      const { date, entryIdx, field } = entryMap[i];
      const num = val !== null ? parseFloat(val) : 0;
      result[date][entryIdx][field] = isNaN(num) ? 0 : num;
    });

    return result;
  }
}

export interface ConsumptionData {
  [date: string]: any[][];
}

// ✅ Initialize API service
export const awsApi = new AwsApiService("rn0Np34StiZ92U0ywZW96MVXBDx1");