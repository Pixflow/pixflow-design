import type { ComponentProps } from 'react';
import styles from './Skeleton.module.css';

// shadcn Skeleton with Pixflow theme tokens.
export function Skeleton({className, ...props}: ComponentProps<'div'>) {
  return <div data-slot="skeleton" aria-hidden="true" className={[styles.skeleton,className].filter(Boolean).join(' ')} {...props}/>;
}
