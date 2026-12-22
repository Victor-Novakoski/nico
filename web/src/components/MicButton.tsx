import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, parseAudio, type AudioResult } from "../api";

export const MAX_RECORD_MS = 60_000;
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/mp4"];

type Props = { onResult: (result: AudioResult) => void };
type Phase = "idle" | "recording" | "sending";

function pickMimeType(): string | undefined {
  return MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
}

export function MicButton({ onResult }: Props) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const starting = useRef(false);
  const cancelStart = useRef(false);

  function release() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    recorder.current = null;
  }

  useEffect(
    () => () => {
      cancelStart.current = true;
      const r = recorder.current;
      if (r && r.state !== "inactive") r.ondataavailable = r.onstop = null;
      if (r && r.state !== "inactive") r.stop();
      release();
    },
    [],
  );

  async function start() {
    if (phase !== "idle" || starting.current) return;
    if (
      typeof MediaRecorder === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setError("Este navegador não grava áudio. Use o ditado do teclado.");
      return;
    }
    setError(null);
    starting.current = true;
    cancelStart.current = false;
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      starting.current = false;
      setError(
        "Sem acesso ao microfone. Libere a permissão no navegador e tente de novo.",
      );
      return;
    }
    starting.current = false;
    if (cancelStart.current) {
      media.getTracks().forEach((t) => t.stop());
      return;
    }
    stream.current = media;
    const mimeType = pickMimeType();
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
    recorder.current = rec;
    rec.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = async () => {
      const type = mimeType ?? rec.mimeType ?? "audio/webm";
      release();
      if (chunks.length === 0) {
        setPhase("idle");
        setError("Não gravei nada. Segure o botão enquanto fala.");
        return;
      }
      setPhase("sending");
      try {
        onResult(await parseAudio(new Blob(chunks, { type })));
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : "Sem conexão com o servidor. Tente de novo.",
        );
      } finally {
        setPhase("idle");
      }
    };
    rec.start();
    setPhase("recording");
    timer.current = setTimeout(stop, MAX_RECORD_MS);
  }

  function stop() {
    cancelStart.current = true;
    const r = recorder.current;
    if (r && r.state !== "inactive") r.stop();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (e.repeat) return;
    if (phase === "recording") stop();
    else void start();
  }

  const label =
    phase === "recording"
      ? "Gravando… solte para enviar"
      : phase === "sending"
        ? "Enviando…"
        : "Segure para falar";

  return (
    <div className="mt-2 flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        size="lg"
        className="w-full touch-none select-none"
        disabled={phase === "sending"}
        aria-pressed={phase === "recording"}
        onPointerDown={() => void start()}
        onPointerUp={stop}
        onPointerLeave={() => phase === "recording" && stop()}
        onPointerCancel={stop}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          if (e.key === "Enter" || e.key === " ") e.preventDefault();
        }}
        onClick={(e) => e.preventDefault()}
      >
        {label}
      </Button>
      {error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
