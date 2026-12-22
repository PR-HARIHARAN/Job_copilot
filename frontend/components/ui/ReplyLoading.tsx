"use client";

import { useEffect, useState } from "react";

export function ReplyLoading({ startedAt }: { startedAt: number }) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const update = () => setElapsed((performance.now() - startedAt) / 1000);
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return <div className="chat-reply-loading" role="status">
    <span className="search-pixel-loader" aria-hidden="true">
      {Array.from({ length: 9 }, (_, index) => <i key={index} />)}
    </span>
    <span>Waiting for reply</span>
    <span className="chat-reply-elapsed" aria-hidden="true">{elapsed.toFixed(1)}s</span>
  </div>;
}
