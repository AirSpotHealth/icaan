"use client";
import { useCallback, useEffect, useRef, useState } from "react";

// The Google tab has no opener. Check the HttpOnly session on return; never
// exchange credentials or infer authentication from a message or URL parameter.
export function useReadingAuth(onSignedIn: () => Promise<void>) {
  const [cognito, setCognito] = useState<boolean | null>(null);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const callback = useRef(onSignedIn);
  const inflight = useRef<AbortController | null>(null);
  useEffect(() => {
    callback.current = onSignedIn;
  }, [onSignedIn]);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/account", { cache: "no-store", signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        {
          const data = await r.json();
          setGoogleEnabled(data.googleEnabled === true);
          setCognito(data.cognitoEnabled === true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Sign-in is unavailable. Please try again.");
      });
    return () => {
      controller.abort();
      inflight.current?.abort();
    };
  }, []);
  const check = useCallback(async (explicit = false) => {
    if (inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    setChecking(true);
    setError("");
    try {
      const response = await fetch("/api/account", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok)
        throw Error("Unable to check sign-in. Please try again.");
      const status = await response.json();
      if (controller.signal.aborted) return;
      if (status.authenticated === true) {
        setWaiting(false);
        await callback.current();
      } else if (explicit) {
        setError(
          "Sign-in is not complete yet. Finish in the sign-in tab and return here.",
        );
      }
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : "Unable to check sign-in.");
    } finally {
      if (!controller.signal.aborted) setChecking(false);
      inflight.current = null;
    }
  }, []);
  useEffect(() => {
    if (!waiting) return;
    const returned = () => {
      if (document.visibilityState === "visible") void check();
    };
    window.addEventListener("focus", returned);
    document.addEventListener("visibilitychange", returned);
    return () => {
      window.removeEventListener("focus", returned);
      document.removeEventListener("visibilitychange", returned);
    };
  }, [waiting, check]);
  return {
    cognito,
    googleEnabled,
    waiting,
    checking,
    error,
    check,
    start: () => {
      setWaiting(true);
      setError("");
    },
  };
}
