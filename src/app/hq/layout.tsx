import type { Metadata } from 'next';
import '@/hq/ui/hq.css';

export const metadata: Metadata = { title: 'Headquarters | YouthStudio', robots: { index: false, follow: false } };
export default function Layout({ children }: { children: React.ReactNode }) { return children; }
