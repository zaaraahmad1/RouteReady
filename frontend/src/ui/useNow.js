import { useEffect, useState } from "react";

/*
  The current time, refreshed every minute (or `everyMs`), so screens that depend on the
  clock (a shift that has finished, changes that have closed) update by themselves.
*/
export default function useNow(everyMs = 60_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
