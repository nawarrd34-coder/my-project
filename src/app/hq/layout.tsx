import type { Metadata, Viewport } from 'next';
import '@/hq/ui/hq.css';

export const metadata: Metadata = {
  title: 'Headquarters | YouthStudio', robots: { index: false, follow: false },
  manifest: '/hq/app.webmanifest', icons: { apple: '/hq/icon-180.png' }, appleWebApp: { capable: true, title: 'Headquarters', statusBarStyle: 'black-translucent' }, formatDetection: { telephone: false },
};
// The page reaches under the notch and the home bar; hq.css keeps controls clear of both.
export const viewport: Viewport = { themeColor: '#140d26', width: 'device-width', initialScale: 1, viewportFit: 'cover', interactiveWidget: 'resizes-content' };
export default function Layout({ children }: { children: React.ReactNode }) { return children; }
