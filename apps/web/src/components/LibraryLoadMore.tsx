import { useEffect, useRef } from 'react';
import { Button } from '@open-design/components';

export function LibraryLoadMore({ onLoad, paused = false }: { onLoad: () => void; paused?: boolean }) {
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = sentinel.current;
    if (!target || paused || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        onLoad();
      }
    }, {rootMargin:'200px 0px'});
    observer.observe(target);
    return () => observer.disconnect();
  }, [onLoad, paused]);
  return <div ref={sentinel}>
    <Button variant="ghost" onClick={onLoad}>{paused ? 'Retry' : 'Load more'}</Button>
  </div>;
}
