import { useEffect, useRef, useState, type Ref } from "react";
import { Textarea } from "@/components/ui/textarea";
import { previewDrafts, type DraftSpan } from "../api";
import { PhraseLegend, PhraseText } from "./PhraseHighlight";

const PAUSE_MS = 350;
const MAX_TEXT = 500; // o que o servidor aceita

type Reading = { text: string; spans: DraftSpan[] };

/** Os trechos que ainda valem: os que terminam antes do que mudou desde a leitura. */
function stillValid({ text, spans }: Reading, now: string): DraftSpan[] {
  if (text === now) return spans;
  let same = 0;
  while (same < text.length && text[same] === now[same]) same++;
  return spans.filter((s) => s.end < same);
}

type Props = {
  ref?: Ref<HTMLTextAreaElement>;
  id: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
};

/**
 * Campo da frase, com cada trecho na cor do que ele virou. Um campo de texto não aceita cores
 * por trecho: o texto dele fica transparente sobre uma cópia pintada. As duas camadas precisam
 * da mesma letra, da mesma margem e da mesma rolagem.
 */
export function PhraseField({ value, onChange, ...props }: Props) {
  const [reading, setReading] = useState<Reading>({ text: "", spans: [] });
  const copy = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const phrase = value.trim();
    if (!phrase || phrase.length > MAX_TEXT) return;
    let active = true;
    const timer = setTimeout(() => {
      previewDrafts(phrase)
        .then((result) => {
          if (!active) return;
          const start = value.indexOf(phrase); // o servidor lê sem o espaço do começo
          const spans = (result.drafts ?? []).flatMap((d) => d.spans ?? []);
          setReading({
            text: value,
            spans: spans.map((s) => ({
              ...s,
              start: s.start + start,
              end: s.end + start,
            })),
          });
        })
        // Só pinta a frase: sem rede, o campo continua igual, sem cor.
        .catch(() => {});
    }, PAUSE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [value]);

  const spans = stillValid(reading, value);
  const text =
    "p-[18px] font-display text-2xl leading-[1.6] md:text-2xl break-words whitespace-pre-wrap";
  return (
    <>
      <div className="relative rounded-[22px] bg-card">
        <div
          ref={copy}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 overflow-hidden border border-transparent text-foreground forced-colors:hidden ${text}`}
        >
          <PhraseText phrase={value} spans={spans} />
        </div>
        <Textarea
          {...props}
          rows={3}
          className={`relative field-sizing-content max-h-[50dvh] min-h-36 resize-none [scrollbar-width:none] rounded-[22px] border-border bg-transparent text-transparent caret-foreground ${text}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onScroll={(e) => {
            if (copy.current)
              copy.current.scrollTop = e.currentTarget.scrollTop;
          }}
        />
      </div>
      <PhraseLegend phrase={value} spans={spans} />
    </>
  );
}
