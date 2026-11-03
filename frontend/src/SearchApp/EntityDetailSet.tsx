import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type DataMeta from "./DataMeta";
import "./EntityDetailSet.css";

export function EntityDetailSet({ column, items, renderItem }: { column: DataMeta; items: string[]; renderItem?: (value: string) => ReactNode }) {
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const trigger = triggerRef.current!.getBoundingClientRect();
      const panel = panelRef.current!.getBoundingClientRect();
      const right = trigger.right + 8;
      const left = right + panel.width <= window.innerWidth - 8 ? right : trigger.left - panel.width - 8;
      setPosition({
        left: Math.max(8, Math.min(left, window.innerWidth - panel.width - 8)),
        top: Math.max(8, Math.min(trigger.top, window.innerHeight - panel.height - 8)),
      });
    };

    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, items]);

  return <>
    <button ref={triggerRef} type="button" className="entity-detail-set__trigger" popoverTarget={panelId} aria-haspopup="dialog" aria-expanded={open} aria-controls={panelId}>
      {items.length} {items.length === 1 ? "item" : "items"}
    </button>
    <div ref={panelRef} id={panelId} popover="auto" role="dialog" aria-label={`${column.show_name} values`} className="entity-detail-set__panel"
      onToggle={event => setOpen(event.newState === "open")} style={position ?? { visibility: "hidden" }}>
      <header><strong>{column.show_name}</strong><button type="button" popoverTarget={panelId} popoverTargetAction="hide" aria-label={`Close ${column.show_name} values`}>Close</button></header>
      <ul>{items.map((item, index) => <li key={index}>{renderItem ? renderItem(item) : column.renderSetItem(item)}</li>)}</ul>
    </div>
  </>;
}
