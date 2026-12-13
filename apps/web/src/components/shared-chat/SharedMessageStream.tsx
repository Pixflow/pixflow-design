import { MessageScroller, MessageScrollerProvider, MessageScrollerViewport, MessageScrollerContent, MessageScrollerButton, ChatTranscriptItem } from '../chat/MessageScroller';
import type {
  MutableRefObject,
  ReactNode,
} from 'react';
import { LoaderIcon } from 'lucide-react';
import styles from '../WorkspaceLoading.module.css';
import { Icon } from '../Icon';
import type { Dict } from '../../i18n/types';

type TranslateFn = (key: keyof Dict, vars?: Record<string, string | number>) => string;

// Pixflow-owned: reusable message stream shell. It deliberately accepts the
// rendered rows as children so the existing workspace renderer remains the
// source of truth until the Bricks Agent has its own conversation state.
export function SharedMessageStream({
  scrollSessionKey,
  logRef,
  loading,
  historyLoading = false,
  emptyState,
  rows,
  historyControls,
  errorNode,
  guidanceNode,
  scrollToLatestLabel,
  jumpToLatestLabel,
  t,
}: {
  scrollSessionKey?: string | null;
  logRef: MutableRefObject<HTMLDivElement | null>;
  loading: boolean;
  historyLoading?: boolean;
  emptyState?: ReactNode;
  rows: ReactNode;
  historyControls?: ReactNode;
  errorNode?: ReactNode;
  guidanceNode?: ReactNode;
  scrollToLatestLabel: string;
  jumpToLatestLabel: string;
  t: TranslateFn;
}) {
  if (historyLoading) return <div className="chat-log-wrap"><SharedChatConversationLoading t={t}/></div>;
  return (
    <MessageScrollerProvider key={scrollSessionKey} autoScroll defaultScrollPosition="end">
      <MessageScroller className="chat-log-wrap">
        {historyControls}
        <MessageScrollerViewport ref={logRef} className={`chat-log${loading ? ' is-loading' : ''}`}
          aria-busy={loading} aria-label={jumpToLatestLabel}>
          <MessageScrollerContent>
            {emptyState && <ChatTranscriptItem messageId="empty">{emptyState}</ChatTranscriptItem>}{rows}
            {loading ? <ChatTranscriptItem messageId="preparing"><SharedChatConversationLoading t={t} /></ChatTranscriptItem> : null}
            {errorNode && <ChatTranscriptItem messageId="error">{errorNode}</ChatTranscriptItem>}
            {guidanceNode && <ChatTranscriptItem messageId="guidance">{guidanceNode}</ChatTranscriptItem>}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton direction="end"
          title={scrollToLatestLabel} aria-label={jumpToLatestLabel}>
          <Icon name="arrow-up" size={12} style={{ transform: 'rotate(180deg)' }} />
          <span>{jumpToLatestLabel}</span>
        </MessageScrollerButton>
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

function SharedChatConversationLoading({ t }: { t: TranslateFn }) {
  return <div className="chat-loading-state">
    <LoaderIcon data-slot="spinner" role="status" aria-label={t('common.loading')}
      className={styles.spinner} size={20}/>
  </div>;
}