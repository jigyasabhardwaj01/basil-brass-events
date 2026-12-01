import type { ReactNode } from 'react';
import { Instrument_Serif, Inter } from 'next/font/google';
import './globals.css';

/**
 * Two typefaces, doing two jobs.
 *
 * Instrument Serif carries the headlines: it is an editorial face with real
 * contrast, and at display sizes it gives the page a voice. Inter does
 * everything that has to be read rather than admired, which on this product
 * is a table of guests someone is scanning under time pressure.
 *
 * Both are loaded through next/font, so they are self-hosted, preloaded and
 * swap-free. No layout shift, no third-party request on first paint.
 */
const display = Instrument_Serif({
  subsets: ['latin'],
  weight: '400',
  style: ['normal', 'italic'],
  variable: '--font-display',
  display: 'swap',
});

const body = Inter({
  subsets: ['latin'],
  variable: '--font-body',
  display: 'swap',
});

export const metadata = {
  title: 'Basil & Brass Events. Every guest accounted for.',
  description: 'One event. Every response. A headcount that adds up.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>{children}</body>
    </html>
  );
}
