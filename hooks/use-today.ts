"use client"

import { useEffect, useState } from "react"

/** The current calendar day. It changes at midnight, so Today and Yesterday stay true in a
 * window that is left open. */
export function useToday() {
  const [today, setToday] = useState(() => new Date().toDateString())
  useEffect(() => {
    const refresh = () => setToday(new Date().toDateString())
    const timer = setInterval(refresh, 60_000)
    document.addEventListener("visibilitychange", refresh)
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh) }
  }, [])
  return today
}
