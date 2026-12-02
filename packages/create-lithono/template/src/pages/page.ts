import { siteTitle } from '@/lib/starter.ts';

export function loader() {
  return { title: siteTitle };
}

export function meta() {
  return { title: siteTitle };
}
