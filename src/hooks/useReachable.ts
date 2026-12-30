import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import { nextAskIn, nextReach, REACHED, serverAnswers } from '../engine/reach';

/** Asks RAT's server now and then whether it is there. False during an outage; `onBack` runs when one ends. */
export function useReachable(onBack: () => void): boolean {
  const [reachable, setReachable] = useState(true);
  const back = useRef(onBack);
  back.current = onBack;

  useEffect(() => {
    let reach = REACHED;
    let timer = 0;
    let asking = false;
    let gone = false;
    const ask = async () => {
      window.clearTimeout(timer);
      if (asking || document.hidden) return; // asked again when the page is looked at
      asking = true;
      const answered = await serverAnswers(apiFetch);
      asking = false;
      if (gone) return;
      const was = reach;
      reach = nextReach(was, answered);
      setReachable(reach.reachable);
      if (reach.reachable && !was.reachable) back.current();
      timer = window.setTimeout(() => void ask(), nextAskIn(reach));
    };
    const onSight = () => {
      if (!document.hidden) void ask();
    };
    void ask();
    document.addEventListener('visibilitychange', onSight);
    return () => {
      gone = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onSight);
    };
  }, []);

  return reachable;
}
