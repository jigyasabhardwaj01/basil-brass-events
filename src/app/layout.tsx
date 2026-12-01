import type { ReactNode } from 'react';
import './globals.css';

export const metadata = {
  title: 'Basil & Brass Events. Every guest accounted for.',
  description: 'One event. Every response. A headcount that adds up.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
