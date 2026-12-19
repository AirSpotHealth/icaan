"use client";
import { useEffect, useRef, useState } from "react";
import { UIIcon } from "./ui-icon";

export function ShareLink({
  path,
  title,
  subject,
}: {
  path: string;
  title: string;
  subject: "location" | "view";
}) {
  const [message, setMessage] = useState("");
  const [fallback, setFallback] = useState("");
  const [busy, setBusy] = useState(false);
  const link = useRef<HTMLInputElement>(null);
  const currentPath = useRef(path);
  currentPath.current = path;
  useEffect(() => {
    setMessage("");
    setFallback("");
  }, [path]);
  useEffect(() => {
    if (fallback) {
      link.current?.focus();
      link.current?.select();
    }
  }, [fallback]);
  async function share() {
    const url = new URL(path, window.location.origin).href;
    setMessage("");
    setFallback("");
    setBusy(true);
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
      } else {
        await navigator.clipboard.writeText(url);
        if (currentPath.current === path) setMessage("Link copied");
      }
    } catch (error) {
      if (
        currentPath.current === path &&
        !(error instanceof DOMException && error.name === "AbortError")
      ) {
        setFallback(url);
        setMessage(`Copy the link below to share this ${subject}.`);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="share-location">
      <button
        type="button"
        className="text-button"
        onClick={share}
        aria-disabled={busy}
        disabled={busy}
      >
        <span>Share {subject}</span>
        <UIIcon name="share" />
      </button>
      {(message || subject === "location") && (
        <span className="share-message" role="status">
          {message}
        </span>
      )}
      {fallback && (
        <input
          ref={link}
          aria-label={
            subject === "location" ? "Location link" : "Map view link"
          }
          value={fallback}
          readOnly
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </div>
  );
}
