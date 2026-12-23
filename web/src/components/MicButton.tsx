import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Mic } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError, parseAudio } from "../api";

export const MAX_RECORD_MS = 60_000;
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/mp4"];

type Props = { onText: (text: string) => void };
type Phase = "idle" | "recording" | "sending";

function pickMimeType(): string | undefined {
  return MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
}

export function MicButton({ onText }: Props) {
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
        const { transcript } = await parseAudio(new Blob(chunks, { type }));
        // Sem transcrição não há frase para mostrar: a tela fica como estava.
        const heard = transcript?.trim();
        if (heard) onText(heard);
        else
          setError(
            "O áudio chegou, mas não consegui transformar em texto. Tente de novo ou escreva a frase.",
          );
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
      ? "Ouvindo… solte quando terminar"
      : phase === "sending"
        ? "Escrevendo o que você falou…"
        : "Segure para falar";

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={label}
        title={label}
        className={`size-[60px] touch-none rounded-full bg-card text-valor select-none [-webkit-touch-callout:none] ${
          phase === "recording" ? "border-valor bg-valor text-background" : ""
        }`}
        disabled={phase === "sending"}
        aria-pressed={phase === "recording"}
        onPointerDown={(e) => {
          if (e.button === 0) void start();
        }}
        // Segurar no toque abriria o menu do navegador.
        onContextMenu={(e) => e.preventDefault()}
        onPointerUp={stop}
        onPointerLeave={() => phase === "recording" && stop()}
        onPointerCancel={stop}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          if (e.key === "Enter" || e.key === " ") e.preventDefault();
        }}
        onClick={(e) => e.preventDefault()}
      >
        <Mic aria-hidden="true" className="size-6" />
      </Button>
      {phase !== "idle" && (
        <p
          role="status"
          className="order-first m-0 basis-full text-center text-sm text-muted-foreground"
        >
          {label}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="order-first m-0 basis-full text-sm text-destructive"
        >
          {error}
        </p>
      )}
    </>
  );
}
