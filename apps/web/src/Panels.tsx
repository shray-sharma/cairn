// Capture and the journal in a browser: panels at the top right, under the icons that open them
// (SPEC 4.18). They stay while other pages are looked at, as their windows do on a PC.
import { useEffect, useRef } from "react";
import { hearPanel, usePanels, type Panel } from "./browser/windows.ts";

const TITLES = { capture: "Capture", journal: "Journal" };

export function Panels() {
  const panels = usePanels();
  if (panels.length === 0) return null;
  return (
    <div className="panels">
      {panels.map((panel) => (
        <PanelFrame key={panel.id} panel={panel} />
      ))}
    </div>
  );
}

function PanelFrame({ panel }: { panel: Panel }) {
  const { kind, src, width, height, ready, asked } = panel;
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const hear = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow) hearPanel(kind, e.data);
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [kind]);

  // The keyboard goes to what's in it, also when it's asked for again.
  const focused = useRef(-1);
  useEffect(() => {
    if (!ready || focused.current === asked) return;
    focused.current = asked;
    frame.current?.contentWindow?.focus();
  }, [ready, asked]);

  return (
    // oxlint-disable-next-line react/iframe-missing-sandbox -- it's Cairn itself
    <iframe
      ref={frame}
      className={ready ? "panel is-ready" : "panel"}
      title={TITLES[kind]}
      src={src}
      style={{ width, height }}
    />
  );
}
