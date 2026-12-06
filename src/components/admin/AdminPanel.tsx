"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import type { LucideIcon } from "lucide-react";
import { ArrowDown, ArrowUp, BookOpen, Check, CircleHelp, FilePlus2, FileText, Link2, LoaderCircle, Mic, Pause, Play, Plus, Save, Square, Trash2, Upload, Users, Video, X } from "lucide-react";

type SupabaseBrowserClient = ReturnType<typeof createClient>;

type PendingUser = {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  status: "pending" | "approved" | "declined";
};

type Book = { id: string; title: string; position: number };
type AudioLesson = {
  id: string;
  title: string;
  position: number;
  summary: string | null;
  audio_path: string;
  image_path: string | null;
};
type Material = { title: string; url: string; type: string };
type Question = { question: string; options: string[]; answer: number; explanation: string };
type Lesson = {
  id: string;
  title: string;
  position: number;
  video_url: string | null;
  summary: string | null;
  materials: Material[];
  quiz: Question[];
};
type LessonDraft = Omit<Lesson, "id" | "video_url" | "summary"> & {
  video_url: string;
  summary: string;
};
type TabId = "users" | "books" | "audio" | "lessons";
type Progress = { percent: number; label: string } | null;

const emptyDraft = (): LessonDraft => ({
  title: "",
  position: 1,
  video_url: "",
  summary: "",
  materials: [],
  quiz: [],
});

type AudioLessonDraft = { title: string; position: number; summary: string };
const AUDIO_MIME_TYPES = ["audio/mpeg", "audio/mp4", "audio/aac", "audio/ogg", "audio/wav", "audio/webm"];
const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
const AUDIO_EXTENSION_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  wav: "audio/wav",
  webm: "audio/webm",
};
const AUDIO_TYPE_ALIASES: Record<string, string> = {
  "audio/mp3": "audio/mpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-aac": "audio/aac",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
};

// Browsers often report .m4a as "audio/x-m4a" or leave the type empty, which made valid files fail validation.
function normalizeAudioFile(file: File): File {
  const base = file.type.split(";")[0].trim().toLowerCase();
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const type = AUDIO_TYPE_ALIASES[base] ?? (AUDIO_MIME_TYPES.includes(base) ? base : AUDIO_EXTENSION_TYPES[extension] ?? base);
  return type === file.type ? file : new File([file], file.name, { type });
}

async function responseJson(response: Response) {
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "The request could not be completed.");
  return result;
}

// Uploads to a Supabase signed URL with XMLHttpRequest so the browser reports real progress.
// Falls back to the normal client upload (no live progress) if the client details are unavailable.
async function uploadToBucket(
  supabase: SupabaseBrowserClient,
  bucket: string,
  upload: { path: string; token: string },
  file: File,
  onProgress: (loadedBytes: number) => void,
) {
  const internals = supabase as unknown as { supabaseUrl?: string; supabaseKey?: string };
  if (!internals.supabaseUrl || !internals.supabaseKey) {
    const { error } = await supabase.storage.from(bucket)
      .uploadToSignedUrl(upload.path, upload.token, file, { contentType: file.type, upsert: false });
    if (error) throw new Error(error.message);
    onProgress(file.size);
    return;
  }

  const encodedPath = upload.path.split("/").map(encodeURIComponent).join("/");
  const url = `${internals.supabaseUrl.replace(/\/$/, "")}/storage/v1/object/upload/sign/${encodeURIComponent(bucket)}/${encodedPath}?token=${encodeURIComponent(upload.token)}`;

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("apikey", internals.supabaseKey as string);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(file.size);
        resolve();
        return;
      }
      let message = "The upload failed. Try again.";
      try {
        const body = JSON.parse(xhr.responseText);
        message = body.message ?? body.error ?? message;
      } catch {
        // keep the default message
      }
      reject(new Error(message));
    };
    xhr.onerror = () => reject(new Error("Network error during upload. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("The upload was cancelled."));
    const body = new FormData();
    body.append("cacheControl", "3600");
    body.append("", file);
    xhr.send(body);
  });
}

function ProgressBar({ percent, label }: { percent: number; label: string }) {
  return (
    <div role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={label} className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-xs font-semibold text-slate-300">
        <span className="min-w-0 truncate">{label}</span>
        <span className="shrink-0 tabular-nums text-emerald-300">{percent}%</span>
      </div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
        <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-200" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

const formatTime = (totalSeconds: number) => `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
const formatSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

type RecorderStatus = "idle" | "recording" | "paused" | "recorded";

function pickRecorderMime() {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function LessonRecorder({ onRecorded, onActiveChange, disabled }: {
  onRecorded: (file: File | null) => void;
  onActiveChange: (active: boolean) => void;
  disabled: boolean;
}) {
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [recordedSize, setRecordedSize] = useState(0);
  const [recError, setRecError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const urlRef = useRef<string | null>(null);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);

  const startTimer = useCallback(() => {
    stopTimer();
    timerRef.current = window.setInterval(() => setSeconds((value) => value + 1), 1000);
  }, [stopTimer]);

  const releaseMedia = useCallback(() => {
    stopTimer();
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    ctxRef.current?.close().catch(() => undefined);
    ctxRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setLevel(0);
  }, [stopTimer]);

  useEffect(() => {
    onActiveChange(status === "recording" || status === "paused");
  }, [status, onActiveChange]);

  useEffect(() => () => {
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
    }
    releaseMedia();
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    onActiveChange(false);
  }, [releaseMedia, onActiveChange]);

  const clearPreview = () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setPreviewUrl(null);
  };

  const start = async () => {
    setRecError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setRecError("This browser can't record audio. Use an up-to-date Chrome, Edge, Firefox, or Safari, and open the site over HTTPS.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      streamRef.current = stream;
      const mime = pickRecorderMime();
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const type = (recorder.mimeType || mime || "audio/webm").split(";")[0];
        const blob = new Blob(chunksRef.current, { type });
        releaseMedia();
        if (!blob.size) {
          setRecError("Nothing was recorded. Check your microphone and try again.");
          setStatus("idle");
          return;
        }
        const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
        const file = new File([blob], `lesson-recording-${stamp}.${extension}`, { type });
        clearPreview();
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        setPreviewUrl(url);
        setRecordedSize(file.size);
        setStatus("recorded");
        onRecorded(file);
      };
      recorderRef.current = recorder;

      const AudioContextClass = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioContextClass) {
        const context = new AudioContextClass();
        ctxRef.current = context;
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        context.createMediaStreamSource(stream).connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        const tick = () => {
          analyser.getByteTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) {
            const centered = (sample - 128) / 128;
            sum += centered * centered;
          }
          setLevel(Math.min(1, Math.sqrt(sum / samples.length) * 3));
          rafRef.current = requestAnimationFrame(tick);
        };
        tick();
      }

      clearPreview();
      onRecorded(null);
      setSeconds(0);
      recorder.start(1000);
      startTimer();
      setStatus("recording");
    } catch (startError) {
      releaseMedia();
      const name = startError instanceof DOMException ? startError.name : "";
      setRecError(
        name === "NotAllowedError" ? "Microphone access is blocked. Allow the microphone in your browser's site settings, then try again."
          : name === "NotFoundError" ? "No microphone was found on this device."
          : "Could not start recording. Close other apps using the microphone and try again.",
      );
      setStatus("idle");
    }
  };

  const togglePause = () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (recorder.state === "recording") {
      recorder.pause();
      stopTimer();
      setStatus("paused");
    } else if (recorder.state === "paused") {
      recorder.resume();
      startTimer();
      setStatus("recording");
    }
  };

  const stop = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  };

  const discard = () => {
    clearPreview();
    setSeconds(0);
    setStatus("idle");
    onRecorded(null);
  };

  const buttonBase = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-black disabled:opacity-50";

  return (
    <section className="space-y-3 rounded-xl border border-white/10 bg-slate-950/60 p-4">
      <div className="flex items-center gap-2">
        <Mic className="h-4 w-4 text-emerald-400" />
        <h3 className="text-sm font-bold text-white">Record this lesson now</h3>
      </div>

      {status === "idle" && (
        <>
          <p className="text-xs leading-5 text-slate-500">Record straight from your microphone. When you stop, you can listen back before uploading.</p>
          <button type="button" disabled={disabled} onClick={() => { void start(); }} className={`${buttonBase} w-full bg-emerald-500 text-slate-950 hover:bg-emerald-400 sm:w-auto`}>
            <Mic className="h-4 w-4" /> Start recording
          </button>
        </>
      )}

      {(status === "recording" || status === "paused") && (
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${status === "recording" ? "animate-pulse bg-rose-500" : "bg-amber-400"}`} />
            <span className="text-2xl font-black tabular-nums text-white">{formatTime(seconds)}</span>
            <span className="text-xs font-semibold text-slate-400">{status === "recording" ? "Recording" : "Paused"}</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800" aria-hidden="true">
            <div className="h-full rounded-full bg-emerald-400 transition-[width] duration-75" style={{ width: `${Math.round(level * 100)}%` }} />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <button type="button" onClick={togglePause} className={`${buttonBase} border border-white/10 text-slate-200 hover:bg-white/5`}>
              {status === "recording" ? <><Pause className="h-4 w-4" /> Pause</> : <><Play className="h-4 w-4" /> Resume</>}
            </button>
            <button type="button" onClick={stop} className={`${buttonBase} bg-rose-500 text-white hover:bg-rose-400`}>
              <Square className="h-4 w-4" /> Stop
            </button>
          </div>
        </div>
      )}

      {status === "recorded" && previewUrl && (
        <div className="space-y-3">
          <audio controls src={previewUrl} className="w-full" />
          <p className="text-xs text-emerald-300">Recording ready ({formatTime(seconds)}, {formatSize(recordedSize)}). It uploads when you save the lesson.</p>
          <button type="button" disabled={disabled} onClick={discard} className={`${buttonBase} w-full border border-white/10 text-slate-200 hover:bg-white/5 sm:w-auto`}>
            <Trash2 className="h-4 w-4" /> Discard and re-record
          </button>
        </div>
      )}

      {recError && <p role="alert" className="text-xs text-rose-300">{recError}</p>}
    </section>
  );
}

export default function AdminPanel() {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const formRef = useRef<HTMLFormElement>(null);
  const [users, setUsers] = useState<PendingUser[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [audioLessons, setAudioLessons] = useState<AudioLesson[]>([]);
  const [books, setBooks] = useState<Book[]>([]);
  const [bookTitle, setBookTitle] = useState("");
  const [bookFile, setBookFile] = useState<File | null>(null);
  const [uploadingBook, setUploadingBook] = useState(false);
  const [bookProgress, setBookProgress] = useState<Progress>(null);
  const [deletingBookId, setDeletingBookId] = useState<string | null>(null);
  const [audioDraft, setAudioDraft] = useState<AudioLessonDraft>({ title: "", position: 1, summary: "" });
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [selectedAudioId, setSelectedAudioId] = useState("");
  const [savingAudio, setSavingAudio] = useState(false);
  const [audioProgress, setAudioProgress] = useState<Progress>(null);
  const [recorderKey, setRecorderKey] = useState(0);
  const [recorderActive, setRecorderActive] = useState(false);
  const [deletingAudioId, setDeletingAudioId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<LessonDraft>(emptyDraft);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [tab, setTab] = useState<TabId>("users");

  const loadAdminData = useCallback(async (): Promise<Lesson[] | null> => {
    setError(null);
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw new Error(sessionError.message);
    if (!session) {
      router.push("/admin/login");
      return null;
    }

    const headers = { Authorization: ["Bearer", session.access_token].join(" "), "Content-Type": "application/json" };
    const [userResponse, lessonResponse, bookResponse, audioResponse] = await Promise.all([
      fetch("/api/admin/users", { headers }),
      fetch("/api/admin/lessons", { headers }),
      fetch("/api/admin/books", { headers }),
      fetch("/api/admin/audio-lessons", { headers }),
    ]);

    if ([userResponse, lessonResponse, bookResponse, audioResponse].some((response) => response.status === 403)) {
      setIsAdmin(false);
      setLoading(false);
      return null;
    }

    const [userData, lessonData, bookData, audioData] = await Promise.all([
      responseJson(userResponse),
      responseJson(lessonResponse),
      responseJson(bookResponse),
      responseJson(audioResponse),
    ]);
    setUsers(userData.users);
    setLessons(lessonData.lessons);
    setBooks(bookData.books);
    setAudioLessons(audioData.lessons);
    setIsAdmin(true);
    setLoading(false);
    return lessonData.lessons as Lesson[];
  }, [router, supabase]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadAdminData().catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : "Could not load admin data.");
        setLoading(false);
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAdminData]);

  // On phones the messages sit above the fold, so bring them into view.
  useEffect(() => {
    if ((error || notice) && window.innerWidth < 1024) window.scrollTo({ top: 0, behavior: "smooth" });
  }, [error, notice]);

  // On phones the editor sits below the list, so jump to it after choosing an item.
  const scrollToForm = () => {
    if (window.innerWidth >= 1024) return;
    window.setTimeout(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  };

  const chooseLesson = (lesson: Lesson, scroll = true) => {
    setSelectedId(lesson.id);
    setDraft({
      title: lesson.title,
      position: lesson.position,
      video_url: lesson.video_url ?? "",
      summary: lesson.summary ?? "",
      materials: Array.isArray(lesson.materials) ? lesson.materials : [],
      quiz: Array.isArray(lesson.quiz) ? lesson.quiz : [],
    });
    setError(null);
    setNotice(null);
    if (scroll) scrollToForm();
  };

  const startNewLesson = () => {
    setSelectedId("");
    setDraft({ ...emptyDraft(), position: lessons.length + 1 });
    setError(null);
    setNotice(null);
    scrollToForm();
  };

  const updateAccess = async (userId: string, action: "approve" | "decline") => {
    setBusyUserId(userId);
    setError(null);
    setNotice(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Sign in again to continue.");
      await responseJson(await fetch("/api/admin/users", {
        method: "POST",
        headers: { Authorization: ["Bearer", session.access_token].join(" "), "Content-Type": "application/json" },
        body: JSON.stringify({ userId, action }),
      }));
      setNotice(action === "approve" ? "Access approved. The student can now open the dashboard." : "Signup declined. The account remains locked.");
      await loadAdminData();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not update access.");
    } finally {
      setBusyUserId(null);
    }
  };

  const uploadBook = async (event: FormEvent) => {
    event.preventDefault();
    if (!bookFile) {
      setError("Choose a PDF file to upload.");
      return;
    }
    if (bookFile.type !== "application/pdf" || bookFile.size > 100 * 1024 * 1024) {
      setError("Choose a PDF file smaller than 100 MB.");
      return;
    }

    const file = bookFile;
    const label = `Uploading ${file.name}`;
    setUploadingBook(true);
    setBookProgress({ percent: 0, label });
    setError(null);
    setNotice(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Sign in again to continue.");
      const headers = { Authorization: ["Bearer", session.access_token].join(" "), "Content-Type": "application/json" };
      const upload = await responseJson(await fetch("/api/admin/books", {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "prepare-upload" }),
      }));
      await uploadToBucket(supabase, "books", upload, file, (loaded) => {
        setBookProgress({ percent: Math.min(99, Math.round((loaded / file.size) * 100)), label });
      });

      setBookProgress({ percent: 100, label: "Saving book..." });
      await responseJson(await fetch("/api/admin/books", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: bookTitle,
          position: books.length + 1,
          file_path: upload.path,
        }),
      }));
      setNotice("Book uploaded to the private library.");
      setBookTitle("");
      setBookFile(null);
      await loadAdminData();
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "Could not upload this book.");
    } finally {
      setUploadingBook(false);
      setBookProgress(null);
    }
  };

  const deleteBook = async (book: Book) => {
    setDeletingBookId(book.id);
    setError(null);
    setNotice(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Sign in again to continue.");
      await responseJson(await fetch("/api/admin/books", {
        method: "DELETE",
        headers: { Authorization: ["Bearer", session.access_token].join(" "), "Content-Type": "application/json" },
        body: JSON.stringify({ id: book.id }),
      }));
      setNotice(book.title + " was removed from the library.");
      await loadAdminData();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete this book.");
    } finally {
      setDeletingBookId(null);
    }
  };

  const chooseAudioLesson = (lesson: AudioLesson) => {
    setSelectedAudioId(lesson.id);
    setAudioDraft({
      title: lesson.title,
      position: lesson.position,
      summary: lesson.summary ?? "",
    });
    setAudioFile(null);
    setImageFile(null);
    setRecorderKey((value) => value + 1);
    setError(null);
    setNotice(null);
    scrollToForm();
  };

  const startNewAudioLesson = () => {
    setSelectedAudioId("");
    setAudioDraft({ title: "", position: audioLessons.length + 1, summary: "" });
    setAudioFile(null);
    setImageFile(null);
    setRecorderKey((value) => value + 1);
    setError(null);
    setNotice(null);
    scrollToForm();
  };

  const saveAudioLesson = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedAudioId && !audioFile) {
      setError("Record or choose an audio file for this lesson.");
      return;
    }
    const audio = audioFile ? normalizeAudioFile(audioFile) : null;
    if (audio && (!AUDIO_MIME_TYPES.includes(audio.type) || audio.size > 100 * 1024 * 1024)) {
      setError("Choose an MP3, M4A, AAC, OGG, WAV, or WebM audio file smaller than 100 MB.");
      return;
    }
    if (imageFile && (!IMAGE_MIME_TYPES.includes(imageFile.type) || imageFile.size > 10 * 1024 * 1024)) {
      setError("Choose a JPG, PNG, or WebP image smaller than 10 MB.");
      return;
    }

    setSavingAudio(true);
    setError(null);
    setNotice(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Sign in again to continue.");
      const headers = { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" };
      const totalBytes = (audio?.size ?? 0) + (imageFile?.size ?? 0);
      let doneBytes = 0;
      const uploadFile = async (file: File, fileType: "audio" | "image") => {
        const label = fileType === "audio" ? "Uploading audio..." : "Uploading cover image...";
        setAudioProgress({ percent: Math.min(99, Math.round((doneBytes / totalBytes) * 100)), label });
        const upload = await responseJson(await fetch("/api/admin/audio-lessons", {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "prepare-upload", file_type: fileType, mime_type: file.type }),
        }));
        if (typeof upload.path !== "string" || typeof upload.token !== "string") {
          throw new Error("The audio upload could not be prepared.");
        }
        await uploadToBucket(supabase, "audio-lessons", upload, file, (loaded) => {
          setAudioProgress({ percent: Math.min(99, Math.round(((doneBytes + loaded) / totalBytes) * 100)), label });
        });
        doneBytes += file.size;
        return upload.path as string;
      };

      const audioPath = audio ? await uploadFile(audio, "audio") : undefined;
      const imagePath = imageFile ? await uploadFile(imageFile, "image") : undefined;
      if (totalBytes > 0) setAudioProgress({ percent: 100, label: "Saving lesson..." });
      const payload = {
        ...audioDraft,
        id: selectedAudioId || undefined,
        summary: audioDraft.summary.trim(),
        ...(audioPath ? { audio_path: audioPath } : {}),
        ...(imagePath ? { image_path: imagePath } : {}),
      };
      const result = await responseJson(await fetch("/api/admin/audio-lessons", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      }));
      if (typeof result.id !== "string") throw new Error("The audio lesson was not saved correctly.");
      setAudioFile(null);
      setImageFile(null);
      setRecorderKey((value) => value + 1);
      await loadAdminData();
      setSelectedAudioId(result.id);
      setNotice(typeof result.warning === "string" ? result.warning : selectedAudioId ? "Audio lesson updated." : "Audio lesson created.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save this audio lesson.");
    } finally {
      setSavingAudio(false);
      setAudioProgress(null);
    }
  };

  const deleteAudioLesson = async (lesson: AudioLesson) => {
    setDeletingAudioId(lesson.id);
    setError(null);
    setNotice(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Sign in again to continue.");
      await responseJson(await fetch("/api/admin/audio-lessons", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: lesson.id }),
      }));
      if (selectedAudioId === lesson.id) startNewAudioLesson();
      setNotice(`${lesson.title} was removed from the audio course.`);
      await loadAdminData();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete this audio lesson.");
    } finally {
      setDeletingAudioId(null);
    }
  };

  const saveLesson = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Sign in again to continue.");
      const payload = {
        ...draft,
        id: selectedId || undefined,
        video_url: draft.video_url.trim(),
        summary: draft.summary.trim(),
        materials: draft.materials.filter((material) => material.title.trim() && material.url.trim()),
        quiz: draft.quiz.filter((question) => question.question.trim()),
      };
      const result = await responseJson(await fetch("/api/admin/lessons", {
        method: "POST",
        headers: { Authorization: ["Bearer", session.access_token].join(" "), "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      // Use the freshly loaded list (the old code read a stale copy, so saved edits could snap back to old values).
      const freshLessons = await loadAdminData();
      const savedLesson = freshLessons?.find((lesson) => lesson.id === result.id);
      if (savedLesson) chooseLesson(savedLesson, false);
      else setSelectedId(result.id);
      setNotice(selectedId ? "Lesson updated." : "Lesson created.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save this lesson.");
    } finally {
      setSaving(false);
    }
  };

  const moveQuestion = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= draft.quiz.length) return;
    setDraft((current) => {
      const quiz = [...current.quiz];
      [quiz[index], quiz[nextIndex]] = [quiz[nextIndex], quiz[index]];
      return { ...current, quiz };
    });
  };

  if (loading) {
    return <div className="flex min-h-[100dvh] items-center justify-center bg-slate-950 text-sm font-semibold text-emerald-400"><LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> Loading admin workspace...</div>;
  }

  if (!isAdmin) {
    return (
      <main className="flex min-h-[100dvh] items-center justify-center bg-slate-950 px-5 text-slate-100">
        <div className="max-w-md rounded-3xl border border-white/10 bg-slate-900 p-8 text-center">
          <Users className="mx-auto h-8 w-8 text-rose-400" />
          <h1 className="mt-4 text-xl font-black text-white">Admin access only</h1>
          <p className="mt-2 text-sm text-slate-400">This account is not on the administrator allowlist.</p>
          <a href="/dashboard" className="mt-6 inline-flex rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-bold text-white">Return to dashboard</a>
        </div>
      </main>
    );
  }

  const tabs: { id: TabId; label: string; icon: LucideIcon; badge?: number }[] = [
    { id: "users", label: "Signups", icon: Users, badge: users.filter((user) => user.status === "pending").length },
    { id: "books", label: "Books", icon: BookOpen },
    { id: "audio", label: "Audio course", icon: Mic },
    { id: "lessons", label: "Course lessons", icon: Video },
  ];

  return (
    <main className="admin-root min-h-[100dvh] bg-slate-950 px-4 py-6 text-slate-100 sm:px-6 lg:px-8">
      {/* iOS Safari zooms the page when a focused field is under 16px, so keep fields at 16px on phones. */}
      <style>{`@media (max-width: 639px) { .admin-root input:not([type="radio"]):not([type="file"]):not([type="checkbox"]), .admin-root textarea { font-size: 16px !important; } }`}</style>
      <div className="mx-auto max-w-7xl">
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-white/5 pb-6 sm:mb-8">
          <div>
            <a href="/dashboard" className="text-xs font-bold text-emerald-400 hover:text-emerald-300">← Student dashboard</a>
            <h1 className="mt-3 text-2xl font-black tracking-tight text-white sm:text-3xl">Admin workspace</h1>
            <p className="mt-1 text-sm text-slate-400">Approve access requests and manage course lessons.</p>
          </div>
          <div role="tablist" className="grid w-full grid-cols-2 gap-1 rounded-xl border border-white/10 bg-slate-900 p-1 sm:flex sm:w-auto">
            {tabs.map(({ id, label, icon: Icon, badge }) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2.5 text-sm font-bold sm:px-4 ${tab === id ? "bg-emerald-500 text-slate-950" : "text-slate-400 hover:text-white"}`}>
                <Icon className="h-4 w-4" /> {label}
                {badge !== undefined && <span className="rounded-full bg-black/10 px-2 py-0.5 text-xs">{badge}</span>}
              </button>
            ))}
          </div>
        </header>

        {error && <p role="alert" className="mb-5 break-words rounded-xl border border-rose-500/20 bg-rose-500/5 p-4 text-sm text-rose-300">{error}</p>}
        {notice && <p role="status" className="mb-5 break-words rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4 text-sm text-emerald-300">{notice}</p>}

        {tab === "users" ? (
          <section className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-xl font-bold text-white">Signup approvals</h2>
                <p className="mt-1 text-sm text-slate-400">Review every signup. Approving grants access; declining keeps the account locked.</p>
              </div>
              <button type="button" onClick={() => loadAdminData().catch((refreshError: unknown) => setError(refreshError instanceof Error ? refreshError.message : "Could not refresh."))} className="min-h-11 rounded-xl border border-white/10 px-4 py-2 text-xs font-bold text-slate-300 hover:bg-white/5">Refresh queue</button>
            </div>
            {users.length ? (
              <div className="overflow-hidden rounded-2xl border border-white/10 bg-slate-900/60">
                <div className="hidden grid-cols-[1fr_1fr_120px_120px_230px] gap-4 border-b border-white/5 px-5 py-3 text-[10px] font-bold uppercase tracking-wider text-slate-500 lg:grid">
                  <span>Name</span><span>Email</span><span>Signup date</span><span>Status</span><span>Action</span>
                </div>
                {users.map((user) => (
                  <div key={user.id} className="grid gap-3 border-b border-white/5 p-4 last:border-0 sm:p-5 lg:grid-cols-[1fr_1fr_120px_120px_230px] lg:items-center lg:gap-4">
                    <p className="font-bold text-white">{user.name || "New student"}</p>
                    <p className="break-all text-sm text-slate-300">{user.email}</p>
                    <p className="text-xs text-slate-500">{new Date(user.createdAt).toLocaleDateString()}</p>
                    <span className={`text-xs font-bold ${user.status === "approved" ? "text-emerald-400" : user.status === "declined" ? "text-rose-300" : "text-amber-300"}`}>
                      {user.status === "approved" ? "Approved" : user.status === "declined" ? "Declined" : "Pending"}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {user.status !== "approved" && (
                        <button type="button" disabled={busyUserId === user.id} onClick={() => { void updateAccess(user.id, "approve"); }} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2.5 text-xs font-black text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50 lg:flex-none">
                          {busyUserId === user.id ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                          {user.status === "declined" ? "Restore access" : "Approve"}
                        </button>
                      )}
                      {user.status !== "declined" && (
                        <button type="button" disabled={busyUserId === user.id} onClick={() => { void updateAccess(user.id, "decline"); }} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-500/20 px-3 py-2.5 text-xs font-bold text-rose-300 transition hover:bg-rose-500/10 disabled:opacity-50 lg:flex-none">
                          <X className="h-4 w-4" />{user.status === "approved" ? "Revoke" : "Decline"}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="rounded-2xl border border-dashed border-white/10 bg-slate-900/30 p-10 text-center"><Check className="mx-auto h-8 w-8 text-emerald-400" /><p className="mt-3 font-bold text-white">No signups yet</p><p className="mt-1 text-sm text-slate-500">New account requests will appear here.</p></div>}
          </section>
        ) : tab === "books" ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,0.8fr)]">
            <section className="rounded-2xl border border-white/10 bg-slate-900/60 p-4 sm:p-7">
              <h2 className="text-xl font-black text-white">Private book library</h2>
              <p className="mt-1 text-sm text-slate-400">Upload PDFs to the private storage bucket. Students with access can read them from their dashboard.</p>
              <div className="mt-5 space-y-3">
                {books.map((book) => (
                  <div key={book.id} className="flex items-center gap-3 rounded-xl border border-white/5 bg-slate-950/60 p-3 sm:p-4">
                    <FileText className="h-5 w-5 shrink-0 text-emerald-400" />
                    <span className="min-w-0 flex-1 truncate text-sm font-bold text-white">{book.title}</span>
                    <button type="button" disabled={deletingBookId === book.id} onClick={() => { void deleteBook(book); }} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-rose-300 hover:bg-rose-500/10 disabled:opacity-50" aria-label={`Delete ${book.title}`}>
                      {deletingBookId === book.id ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    </button>
                  </div>
                ))}
                {!books.length && <p className="rounded-xl border border-dashed border-white/10 p-6 text-center text-sm text-slate-500">No books uploaded yet.</p>}
              </div>
            </section>
            <form onSubmit={uploadBook} className="space-y-5 rounded-2xl border border-white/10 bg-slate-900/60 p-4 sm:p-7">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">Add a book</p>
                <h2 className="mt-1 text-xl font-black text-white">Upload PDF</h2>
              </div>
              <label className="block space-y-2 text-xs font-bold text-slate-300">Book title
                <input required maxLength={200} value={bookTitle} onChange={(event) => setBookTitle(event.target.value)} className="w-full rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm font-medium text-white outline-none focus:border-emerald-500" placeholder="e.g. Stop Waiting. Start Building." />
              </label>
              <label className="block space-y-2 text-xs font-bold text-slate-300">PDF file (up to 100 MB)
                <input key={bookFile ? bookFile.name : "no-book"} required type="file" accept="application/pdf,.pdf" disabled={uploadingBook} onChange={(event) => setBookFile(event.target.files?.[0] ?? null)} className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-3 text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-500 file:px-3 file:py-2 file:text-xs file:font-bold file:text-slate-950" />
              </label>
              {bookProgress && <ProgressBar percent={bookProgress.percent} label={bookProgress.label} />}
              <button type="submit" disabled={uploadingBook} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-black text-slate-950 hover:bg-emerald-400 disabled:opacity-50">
                {uploadingBook ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {uploadingBook ? (bookProgress ? `Uploading... ${bookProgress.percent}%` : "Uploading...") : "Upload book"}
              </button>
            </form>
          </div>
        ) : tab === "audio" ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <section className="rounded-2xl border border-white/10 bg-slate-900/60 p-4 sm:p-7">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-black text-white">Audio course lessons</h2>
                  <p className="mt-1 text-sm text-slate-400">Build the course by adding numbered audio lessons.</p>
                </div>
                <button type="button" onClick={startNewAudioLesson} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-black text-slate-950"><Plus className="h-3.5 w-3.5" /> Add lesson</button>
              </div>
              <div className="mt-5 space-y-2">
                {audioLessons.map((lesson) => (
                  <div key={lesson.id} className={`flex items-center gap-3 rounded-xl border p-3 ${selectedAudioId === lesson.id ? "border-emerald-500/30 bg-emerald-500/5" : "border-white/5 bg-slate-950/50"}`}>
                    <button type="button" onClick={() => chooseAudioLesson(lesson)} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-emerald-300">{lesson.position}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-bold text-white">{lesson.title}</span>
                        <span className="text-xs text-slate-500">{lesson.image_path ? "Cover image added" : "No cover image"}</span>
                      </span>
                    </button>
                    <button type="button" disabled={deletingAudioId === lesson.id} onClick={() => { void deleteAudioLesson(lesson); }} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-rose-300 hover:bg-rose-500/10 disabled:opacity-50" aria-label={`Delete ${lesson.title}`}>
                      {deletingAudioId === lesson.id ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    </button>
                  </div>
                ))}
                {!audioLessons.length && <p className="rounded-xl border border-dashed border-white/10 p-6 text-center text-sm text-slate-500">No audio lessons yet. Add the first lesson to start your course.</p>}
              </div>
            </section>

            <form ref={formRef} key={selectedAudioId || "new-audio-lesson"} onSubmit={saveAudioLesson} className="scroll-mt-4 space-y-5 rounded-2xl border border-white/10 bg-slate-900/60 p-4 sm:p-7">
              <div className="border-b border-white/5 pb-4">
                <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">{selectedAudioId ? "Edit audio lesson" : "Add to audio course"}</p>
                <h2 className="mt-1 break-words text-xl font-black text-white">{audioDraft.title || "Lesson details"}</h2>
              </div>
              <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
                <label className="space-y-2 text-xs font-bold text-slate-300">Lesson title
                  <input required maxLength={200} value={audioDraft.title} onChange={(event) => setAudioDraft({ ...audioDraft, title: event.target.value })} className="w-full rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm font-medium text-white outline-none focus:border-emerald-500" placeholder="e.g. Finding your first customers" />
                </label>
                <label className="space-y-2 text-xs font-bold text-slate-300">Lesson number
                  <input required type="number" min={1} step={1} value={audioDraft.position} onChange={(event) => setAudioDraft({ ...audioDraft, position: Number(event.target.value) })} className="w-full rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm font-medium text-white outline-none focus:border-emerald-500" />
                </label>
              </div>

              <LessonRecorder key={recorderKey} disabled={savingAudio} onRecorded={setAudioFile} onActiveChange={setRecorderActive} />

              <label className="block space-y-2 text-xs font-bold text-slate-300">Or upload an audio file (up to 100 MB)
                <input key={audioFile?.name ?? selectedAudioId} required={!selectedAudioId && !audioFile} disabled={savingAudio || recorderActive} type="file" accept="audio/mpeg,audio/mp4,audio/aac,audio/ogg,audio/wav,audio/webm,.mp3,.m4a,.aac,.ogg,.wav,.webm" onChange={(event) => { setAudioFile(event.target.files?.[0] ?? null); setRecorderKey((value) => value + 1); }} className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-3 text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-500 file:px-3 file:py-2 file:text-xs file:font-bold file:text-slate-950" />
                <span className="block font-normal text-slate-500">{selectedAudioId ? "Leave empty to keep the current recording." : "Supported: MP3, M4A, AAC, OGG, WAV, or WebM."}</span>
              </label>
              <label className="block space-y-2 text-xs font-bold text-slate-300">Optional lesson image (up to 10 MB)
                <input key={imageFile?.name ?? `${selectedAudioId}-image`} disabled={savingAudio} type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={(event) => setImageFile(event.target.files?.[0] ?? null)} className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-3 text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-700 file:px-3 file:py-2 file:text-xs file:font-bold file:text-white" />
                <span className="block font-normal text-slate-500">{selectedAudioId ? "Choose an image to replace the current one." : "Add a JPG, PNG, or WebP cover image."}</span>
              </label>
              <label className="block space-y-2 text-xs font-bold text-slate-300">Explanation or lesson notes
                <textarea rows={7} maxLength={20000} value={audioDraft.summary} onChange={(event) => setAudioDraft({ ...audioDraft, summary: event.target.value })} className="w-full resize-y rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm font-medium leading-6 text-white outline-none focus:border-emerald-500" placeholder="Add an explanation, key ideas, or notes for learners..." />
              </label>
              {audioProgress && <ProgressBar percent={audioProgress.percent} label={audioProgress.label} />}
              {recorderActive && <p className="text-xs text-amber-300">Stop the recording to save this lesson.</p>}
              <button type="submit" disabled={savingAudio || recorderActive} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-black text-slate-950 hover:bg-emerald-400 disabled:opacity-50">
                {savingAudio ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {savingAudio ? (audioProgress ? `${audioProgress.label.replace("...", "")} ${audioProgress.percent}%` : "Saving audio lesson...") : selectedAudioId ? "Save changes" : "Upload audio lesson"}
              </button>
            </form>
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
            <aside className="rounded-2xl border border-white/10 bg-slate-900/60 p-4">
              <div className="mb-3 flex items-center justify-between px-1">
                <h2 className="font-bold text-white">Video lessons</h2>
                <button type="button" onClick={startNewLesson} className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-emerald-500 px-3 py-2 text-[11px] font-black text-slate-950"><Plus className="h-3.5 w-3.5" /> Add</button>
              </div>
              <div className="space-y-1">
                {lessons.map((lesson) => (
                  <button key={lesson.id} type="button" onClick={() => chooseLesson(lesson)} className={`flex min-h-11 w-full items-center gap-3 rounded-xl p-3 text-left transition ${selectedId === lesson.id ? "bg-emerald-500/10 ring-1 ring-emerald-500/20" : "hover:bg-white/5"}`}>
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-400">{lesson.position}</span>
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-200">{lesson.title}</span>
                    {lesson.video_url && <Link2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                  </button>
                ))}
                {!lessons.length && <p className="p-3 text-xs leading-5 text-slate-500">No lessons yet. Add the first lesson to start building the course.</p>}
              </div>
            </aside>

            <form ref={formRef} onSubmit={saveLesson} className="scroll-mt-4 min-w-0 space-y-6 rounded-2xl border border-white/10 bg-slate-900/60 p-4 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/5 pb-4">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">{selectedId ? "Edit course lesson" : "New course lesson"}</p>
                  <h2 className="mt-1 break-words text-xl font-black text-white">{draft.title || "Lesson details"}</h2>
                </div>
                <button type="submit" disabled={saving} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-black text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto">
                  {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {selectedId ? "Save changes" : "Create lesson"}
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
                <label className="space-y-2 text-xs font-bold text-slate-300">Lesson title
                  <input required maxLength={200} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} className="w-full rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm font-medium text-white outline-none focus:border-emerald-500" placeholder="e.g. Finding your first digital product idea" />
                </label>
                <label className="space-y-2 text-xs font-bold text-slate-300">Order
                  <input required type="number" min={0} step={1} value={draft.position} onChange={(event) => setDraft({ ...draft, position: Number(event.target.value) })} className="w-full rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm font-medium text-white outline-none focus:border-emerald-500" />
                </label>
              </div>

              <label className="block space-y-2 text-xs font-bold text-slate-300">Unlisted YouTube URL
                <input type="url" value={draft.video_url ?? ""} onChange={(event) => setDraft({ ...draft, video_url: event.target.value })} className="w-full rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm font-medium text-white outline-none focus:border-emerald-500" placeholder="https://youtu.be/..." />
                <span className="block font-normal text-slate-500">Use an unlisted link. Students with approved access can view it in the course player.</span>
              </label>

              <label className="block space-y-2 text-xs font-bold text-slate-300">Lesson summary
                <textarea rows={5} maxLength={20000} value={draft.summary ?? ""} onChange={(event) => setDraft({ ...draft, summary: event.target.value })} className="w-full resize-y rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm font-medium leading-6 text-white outline-none focus:border-emerald-500" placeholder="Key ideas and takeaways shown after the video ends..." />
              </label>

              <section className="space-y-3 rounded-xl border border-white/5 bg-slate-950/60 p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2"><FileText className="h-4 w-4 text-sky-400" /><h3 className="text-sm font-bold text-white">Materials</h3></div>
                  <button type="button" onClick={() => setDraft({ ...draft, materials: [...draft.materials, { title: "", url: "", type: "Resource" }] })} className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-white/10 px-3 py-2 text-xs font-bold text-slate-300 hover:bg-white/5"><FilePlus2 className="h-3.5 w-3.5" /> Add material</button>
                </div>
                {draft.materials.map((material, index) => (
                  <div key={index} className="grid gap-2 rounded-xl border border-white/5 p-3 xl:grid-cols-[1fr_1.5fr_120px_44px]">
                    <input aria-label="Material title" value={material.title} onChange={(event) => setDraft({ ...draft, materials: draft.materials.map((entry, i) => i === index ? { ...entry, title: event.target.value } : entry) })} className="rounded-lg border border-white/10 bg-slate-900 px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500" placeholder="Title" />
                    <input aria-label="Material URL" type="url" value={material.url} onChange={(event) => setDraft({ ...draft, materials: draft.materials.map((entry, i) => i === index ? { ...entry, url: event.target.value } : entry) })} className="rounded-lg border border-white/10 bg-slate-900 px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500" placeholder="https://..." />
                    <input aria-label="Material type" value={material.type} onChange={(event) => setDraft({ ...draft, materials: draft.materials.map((entry, i) => i === index ? { ...entry, type: event.target.value } : entry) })} className="rounded-lg border border-white/10 bg-slate-900 px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500" placeholder="PDF, worksheet..." />
                    <button type="button" aria-label="Remove material" onClick={() => setDraft({ ...draft, materials: draft.materials.filter((_, i) => i !== index) })} className="flex h-11 items-center justify-center gap-2 rounded-lg text-xs font-semibold text-slate-500 hover:bg-rose-500/10 hover:text-rose-400 xl:h-auto"><Trash2 className="h-4 w-4" /><span className="xl:hidden">Remove</span></button>
                  </div>
                ))}
                {!draft.materials.length && <p className="text-xs text-slate-500">No materials added. Attach a worksheet, PDF, or helpful link.</p>}
              </section>

              <section className="space-y-4 rounded-xl border border-white/5 bg-slate-950/60 p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2"><CircleHelp className="h-4 w-4 text-violet-300" /><h3 className="text-sm font-bold text-white">Optional quiz</h3></div>
                  <button type="button" onClick={() => setDraft({ ...draft, quiz: [...draft.quiz, { question: "", options: ["", ""], answer: 0, explanation: "" }] })} className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-white/10 px-3 py-2 text-xs font-bold text-slate-300 hover:bg-white/5"><Plus className="h-3.5 w-3.5" /> Add question</button>
                </div>
                {draft.quiz.map((question, index) => (
                  <div key={index} className="space-y-3 rounded-xl border border-white/5 p-3 sm:p-4">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Question {index + 1}</p>
                      <div className="flex items-center gap-1">
                        <button type="button" aria-label="Move question up" disabled={index === 0} onClick={() => moveQuestion(index, -1)} className="flex h-10 w-10 items-center justify-center rounded text-slate-500 hover:bg-white/5 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                        <button type="button" aria-label="Move question down" disabled={index === draft.quiz.length - 1} onClick={() => moveQuestion(index, 1)} className="flex h-10 w-10 items-center justify-center rounded text-slate-500 hover:bg-white/5 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                        <button type="button" aria-label="Remove question" onClick={() => setDraft({ ...draft, quiz: draft.quiz.filter((_, i) => i !== index) })} className="flex h-10 w-10 items-center justify-center rounded text-slate-500 hover:bg-rose-500/10 hover:text-rose-400"><Trash2 className="h-4 w-4" /></button>
                      </div>
                    </div>
                    <input aria-label="Quiz question" value={question.question} onChange={(event) => setDraft({ ...draft, quiz: draft.quiz.map((entry, i) => i === index ? { ...entry, question: event.target.value } : entry) })} className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2.5 text-sm text-white outline-none focus:border-emerald-500" placeholder="Enter your question" />
                    <div className="grid gap-2 sm:grid-cols-2">
                      {question.options.map((option, optionIndex) => (
                        <label key={optionIndex} className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${question.answer === optionIndex ? "border-emerald-500/30 bg-emerald-500/5" : "border-white/5 bg-slate-900"}`}>
                          <input type="radio" name={`correct-${index}`} checked={question.answer === optionIndex} onChange={() => setDraft({ ...draft, quiz: draft.quiz.map((entry, i) => i === index ? { ...entry, answer: optionIndex } : entry) })} className="h-4 w-4 shrink-0 accent-emerald-500" title="Mark as correct answer" />
                          <input aria-label={`Answer option ${optionIndex + 1}`} value={option} onChange={(event) => setDraft({ ...draft, quiz: draft.quiz.map((entry, i) => i === index ? { ...entry, options: entry.options.map((value, j) => j === optionIndex ? event.target.value : value) } : entry) })} className="min-w-0 w-full bg-transparent py-1 text-xs text-white outline-none" placeholder={`Option ${optionIndex + 1}`} />
                          {question.answer === optionIndex && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                        </label>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button type="button" onClick={() => setDraft({ ...draft, quiz: draft.quiz.map((entry, i) => i === index ? { ...entry, options: [...entry.options, ""] } : entry) })} className="min-h-10 text-xs font-bold text-emerald-400 hover:text-emerald-300">+ Add answer option</button>
                      {question.options.length > 2 && <button type="button" onClick={() => setDraft({ ...draft, quiz: draft.quiz.map((entry, i) => i === index ? { ...entry, options: entry.options.slice(0, -1), answer: Math.min(entry.answer, entry.options.length - 2) } : entry) })} className="min-h-10 text-xs font-semibold text-slate-500 hover:text-rose-400">Remove last option</button>}
                    </div>
                    <input aria-label="Answer explanation" value={question.explanation} onChange={(event) => setDraft({ ...draft, quiz: draft.quiz.map((entry, i) => i === index ? { ...entry, explanation: event.target.value } : entry) })} className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500" placeholder="Optional explanation shown after submitting" />
                  </div>
                ))}
                {!draft.quiz.length && <p className="text-xs text-slate-500">No quiz questions. Lessons can be completed without a quiz.</p>}
              </section>

              <div className="flex justify-end border-t border-white/5 pt-4">
                <button type="submit" disabled={saving} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-black text-slate-950 hover:bg-emerald-400 disabled:opacity-50 sm:w-auto">
                  {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {selectedId ? "Save lesson" : "Create lesson"}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </main>
  );
}
