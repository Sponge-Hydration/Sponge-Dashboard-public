import { firebaseService } from "./firebaseService";

const API = "https://bmtbmnwgs2.execute-api.us-east-2.amazonaws.com/v2";

export interface Announcement {
  id: string;
  title: string;
  message: string;
  buttonText: string | null;
  buttonUrl: string | null;
  startsAt: string;
  endsAt: string;
  createdAt: string;
  push: {
    requestedAt: string;
    finished: boolean;
    people: number | null;
    sent: number | null;
    failed: number | null;
  } | null;
}

export interface AnnouncementDraft {
  Title: string;
  Message: string;
  ButtonText?: string;
  ButtonURL?: string;
  StartsAt?: string;
  EndsAt?: string;
}

const MESSAGES: Record<string, string> = {
  no_devices: "Your account has no phone registered. Sign in to the Sponge app on your phone with this same account, allow notifications, then try again.",
  already_pushed: "This announcement was already pushed.",
  not_live: "Only a live announcement can be pushed.",
  not_found: "That announcement no longer exists.",
  failed: "Something went wrong on the server. Nothing was changed as far as we know; reload to check.",
};

const FIELDS: Record<string, string> = { Title: "title", Message: "message", ButtonText: "button text", ButtonURL: "button link" };

/** POST /v2/{type}. Throws an Error whose message can be shown to the user. */
async function call<T>(type: string, body: object = {}): Promise<T> {
  const token = await firebaseService.getIdToken();
  if (!token) throw new Error("Please sign in again.");
  let response: Response;
  try {
    response = await fetch(`${API}/${type}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Couldn't reach the server. Check your connection, then reload to see what was saved.");
  }
  const data = await response.json().catch(() => null);
  if (response.ok && data && !data.error) return data as T;
  const field = FIELDS[data?.details?.[0]?.field];
  if (field) throw new Error(`Check the ${field}.`);
  throw new Error(MESSAGES[data?.error] ?? data?.error ?? "Something went wrong.");
}

export const announcementsApi = {
  list: () => call<{ announcements: Announcement[]; optedIn: number }>("listAnnouncements"),
  create: (draft: AnnouncementDraft) => call<{ announcement: Announcement }>("createAnnouncement", draft),
  end: (id: string) => call("endAnnouncement", { AnnouncementID: id }),
  push: (id: string) => call("pushAnnouncement", { AnnouncementID: id }),
  sendTest: (Title: string, Message: string) => call<{ devices: number }>("testAnnouncementPush", { Title, Message }),
};
