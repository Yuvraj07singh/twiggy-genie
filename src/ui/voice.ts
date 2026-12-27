"use client";
import { useEffect, useRef, useState } from "react";

interface Recognition {
  lang: string; interimResults: boolean;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
}
type Lang = "en-IN" | "hi-IN";

/** Speech in and out, using what the browser ships with. Nothing is sent to our server except the final text. */
export function useVoice(onHeard: (text: string) => void, onPartial: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [lang, setLang] = useState<Lang>("en-IN");
  const [problem, setProblem] = useState("");
  const active = useRef<Recognition | null>(null);

  useEffect(() => {
    setSupported("webkitSpeechRecognition" in window || "SpeechRecognition" in window);
    return () => { active.current?.abort(); window.speechSynthesis?.cancel(); };
  }, []);

  function listen() {
    if (active.current) return active.current.stop();
    const w = window as unknown as Record<string, new () => Recognition>;
    const r = new (w.SpeechRecognition ?? w.webkitSpeechRecognition)!();
    r.lang = lang;
    r.interimResults = true;
    window.speechSynthesis.cancel();
    setProblem("");
    r.onresult = (e) => {
      const last = e.results[e.results.length - 1]!;
      const text = last[0]!.transcript.trim();
      if (last.isFinal) onHeard(text);
      else onPartial(text);
    };
    r.onerror = (e) => setProblem(e.error === "not-allowed" ? "Allow the microphone in your browser to talk to Genie." : e.error === "no-speech" ? "Didn't hear anything. Tap the mic and try again." : "");
    r.onend = () => { active.current = null; setListening(false); };
    active.current = r;
    setListening(true);
    r.start();
  }

  function speak(text: string) {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text.replace(/₹\s?([\d,]+)/g, "$1 rupees").replace(/×/g, ""));
    u.lang = lang;
    u.voice = window.speechSynthesis.getVoices().find((v) => v.lang === lang) ?? null;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }

  return { supported, listening, problem, lang, switchLang: () => setLang(lang === "en-IN" ? "hi-IN" : "en-IN"), listen, speak };
}
