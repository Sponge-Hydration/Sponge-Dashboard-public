import { useCallback, useEffect, useState } from "react";
import { announcementsApi, Announcement, AnnouncementDraft } from "@/services/announcementsApi";
import DashboardLayout from "@/components/DashboardLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { Bell, Megaphone, Smartphone } from "lucide-react";

const TITLE_MAX = 60;
const MESSAGE_MAX = 500;
const BUTTON_MAX = 24;
const DEFAULT_LINK = "https://www.spongehydration.com";

type Pending =
  | { kind: "publish" }
  | { kind: "push"; item: Announcement }
  | { kind: "end"; item: Announcement };

/** Date -> value for <input type="datetime-local">, in this computer's time zone. */
const toLocalInput = (d: Date) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** The API takes UTC without fractions of a second. */
const toUtc = (local: string) => new Date(local).toISOString().replace(/\.\d{3}Z$/, "Z");

const show = (iso: string | Date) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const inAWeek = () => toLocalInput(new Date(Date.now() + 7 * 86400000));

const statusOf = (a: Announcement): "live" | "scheduled" | "ended" => {
  const now = Date.now();
  if (new Date(a.endsAt).getTime() <= now) return "ended";
  return new Date(a.startsAt).getTime() > now ? "scheduled" : "live";
};

const statusBadge = {
  live: { text: "Live", className: "bg-green-100 text-green-800" },
  scheduled: { text: "Scheduled", className: "bg-blue-100 text-blue-800" },
  ended: { text: "Ended", className: "bg-gray-100 text-gray-700" },
};

const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);

const pushResult = (push: NonNullable<Announcement["push"]>) => {
  if (!push.finished) {
    const minutes = (Date.now() - new Date(push.requestedAt).getTime()) / 60000;
    return minutes > 10 ? "Push didn't finish. Some people may not have received it." : "Sending…";
  }
  const failed = push.failed ? `, ${push.failed} failed` : "";
  return `Pushed ${show(push.requestedAt)}: ${people(push.people ?? 0)}, sent to ${push.sent} phone${push.sent === 1 ? "" : "s"}${failed}`;
};

export default function Announcements() {
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [buttonText, setButtonText] = useState("");
  const [buttonUrl, setButtonUrl] = useState(DEFAULT_LINK);
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState(inAWeek);

  const [items, setItems] = useState<Announcement[] | null>(null);
  const [optedIn, setOptedIn] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await announcementsApi.list();
      setItems(result.announcements);
      setOptedIn(result.optedIn);
      setLoadError("");
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // While a push is going out, keep its result up to date.
  const sending = items?.some((a) => a.push && !a.push.finished
    && Date.now() - new Date(a.push.requestedAt).getTime() < 600000);
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [sending, load]);

  const problem = (() => {
    if (!title.trim()) return "Add a title.";
    if (!message.trim()) return "Add a message.";
    if (buttonText.trim() && !/^https:\/\/[^\s"<>]{3,290}$/.test(buttonUrl.trim())) return "The button link must start with https://";
    if (!endsAt) return "Choose when it ends.";
    if (new Date(endsAt).getTime() <= Math.max(Date.now(), startsAt ? new Date(startsAt).getTime() : 0))
      return "The end must be after the start, and in the future.";
    return "";
  })();

  /** Runs one action at a time and shows how it went. */
  const run = async (action: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    try {
      toast.success(await action());
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
      load();
    }
  };

  const sendTest = () => run(async () => {
    const { devices } = await announcementsApi.sendTest(title, message);
    return `Test on its way to your ${devices === 1 ? "phone" : `${devices} phones`}.`;
  });

  const confirm = () => {
    const p = pending;
    setPending(null);
    if (!p) return;
    if (p.kind === "end") run(async () => { await announcementsApi.end(p.item.id); return "Taken down."; });
    if (p.kind === "push") run(async () => { await announcementsApi.push(p.item.id); return "Push started."; });
    if (p.kind === "publish") run(async () => {
      const draft: AnnouncementDraft = { Title: title, Message: message, EndsAt: toUtc(endsAt) };
      if (startsAt) draft.StartsAt = toUtc(startsAt);
      if (buttonText.trim()) Object.assign(draft, { ButtonText: buttonText, ButtonURL: buttonUrl.trim() });
      await announcementsApi.create(draft);
      setTitle(""); setMessage(""); setButtonText(""); setButtonUrl(DEFAULT_LINK); setStartsAt(""); setEndsAt(inAWeek());
      return "Published.";
    });
  };

  const scheduled = !!startsAt && new Date(startsAt).getTime() > Date.now();
  const question = pending && {
    publish: {
      title: "Publish this announcement?",
      text: `Everyone who opens the app sees "${title}" once, ${scheduled ? `from ${show(startsAt)}` : "starting now"} until ${endsAt ? show(endsAt) : ""}. This doesn't send a notification.`,
      action: "Publish",
    },
    push: {
      title: `Send a notification to ${people(optedIn)}?`,
      text: `"${pending.kind === "push" ? pending.item.title : ""}" goes to everyone who turned on Sales and news. It can't be taken back, and each announcement can be pushed only once.`,
      action: "Send notification",
    },
    end: {
      title: "Take this down?",
      text: `"${pending.kind === "end" ? pending.item.title : ""}" stops showing in the app. Notifications already sent stay on people's phones.`,
      action: "Take down",
    },
  }[pending.kind];

  return (
    <DashboardLayout>
      <div className="space-y-6 max-w-5xl">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Megaphone className="h-6 w-6" /> Announcements</h1>
          <p className="text-gray-500">Show a message in the app, and optionally send it as a notification.</p>
        </div>

        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <Card>
            <CardHeader><CardTitle>New announcement</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <Label htmlFor="title">Title</Label>
                  <span className="text-xs text-gray-500">{title.length}/{TITLE_MAX}</span>
                </div>
                <Input id="title" value={title} maxLength={TITLE_MAX} onChange={(e) => setTitle(e.target.value)} placeholder="Holiday sale: 20% off" />
              </div>
              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <Label htmlFor="message">Message</Label>
                  <span className="text-xs text-gray-500">{message.length}/{MESSAGE_MAX}</span>
                </div>
                <Textarea id="message" rows={4} value={message} maxLength={MESSAGE_MAX} onChange={(e) => setMessage(e.target.value)} placeholder="Everything in the shop is 20% off this week." />
                {message.length > 180 && (
                  <p className="text-xs text-gray-500">The app shows all of it. A notification shows the first 180 characters.</p>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="buttonText">Button (optional)</Label>
                  <Input id="buttonText" value={buttonText} maxLength={BUTTON_MAX} onChange={(e) => setButtonText(e.target.value)} placeholder="Shop the sale" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="buttonUrl">Button link</Label>
                  <Input id="buttonUrl" type="url" value={buttonUrl} disabled={!buttonText.trim()} onChange={(e) => setButtonUrl(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="startsAt">Starts (empty = now)</Label>
                  <Input id="startsAt" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="endsAt">Ends</Label>
                  <Input id="endsAt" type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <Button onClick={() => setPending({ kind: "publish" })} disabled={busy || !!problem}>Publish in the app</Button>
                <Button variant="outline" onClick={sendTest} disabled={busy || !title.trim() || !message.trim()}>
                  <Smartphone className="h-4 w-4 mr-2" /> Send a test to my phone
                </Button>
                {problem && (title || message) && <p className="text-sm text-gray-500">{problem}</p>}
              </div>
            </CardContent>
          </Card>

          <div className="space-y-2">
            <p className="text-sm font-medium text-gray-500">Preview</p>
            <div className="rounded-[2rem] bg-gray-400 p-5 flex items-center min-h-[380px]" aria-label="Preview of the message in the app">
              <div className="bg-white rounded-3xl shadow-xl p-5 w-full text-center space-y-3">
                <div className="mx-auto h-12 w-12 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center"><Megaphone className="h-6 w-6" /></div>
                <p className="font-bold text-lg leading-snug break-words">{title || "Title"}</p>
                <p className="text-gray-500 whitespace-pre-line break-words">{message || "Message"}</p>
                <div className="rounded-xl bg-blue-500 text-white font-semibold py-3">{buttonText.trim() || "OK"}</div>
                {buttonText.trim() && <p className="text-sm font-semibold text-gray-500">Close</p>}
              </div>
            </div>
          </div>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Published</CardTitle>
            <CardDescription>{items ? `${people(optedIn)} turned on Sales and news notifications.` : " "}</CardDescription>
          </CardHeader>
          <CardContent>
            {loadError && (
              <div className="flex items-center gap-3 text-sm text-red-600 pb-3">
                {loadError} <Button size="sm" variant="outline" onClick={load}>Try again</Button>
              </div>
            )}
            {!items && !loadError && <Skeleton className="h-20 w-full" />}
            {items?.length === 0 && <p className="text-gray-500">Nothing published yet.</p>}
            <ul className="divide-y">
              {items?.map((a) => {
                const status = statusOf(a);
                return (
                  <li key={a.id} className="py-4 flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-64">
                      <div className="flex items-center gap-2">
                        <span className="font-medium break-words">{a.title}</span>
                        <Badge variant="outline" className={statusBadge[status].className}>{statusBadge[status].text}</Badge>
                      </div>
                      <p className="text-sm text-gray-600 whitespace-pre-line break-words">{a.message}</p>
                      <p className="text-xs text-gray-500 mt-1">{show(a.startsAt)} to {show(a.endsAt)}</p>
                      {a.push && <p className="text-xs text-gray-500">{pushResult(a.push)}</p>}
                    </div>
                    <div className="flex gap-2">
                      {status === "live" && !a.push && (
                        <Button size="sm" disabled={busy || optedIn === 0} onClick={() => setPending({ kind: "push", item: a })}>
                          <Bell className="h-4 w-4 mr-2" /> Send notification
                        </Button>
                      )}
                      {status !== "ended" && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setPending({ kind: "end", item: a })}>Take down</Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      </div>

      <AlertDialog open={!!pending} onOpenChange={(open) => { if (!open) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{question?.title}</AlertDialogTitle>
            <AlertDialogDescription>{question?.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirm}>{question?.action}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DashboardLayout>
  );
}
