import './styles.css'
import { ToastProvider } from '@/app/components/Toast'
import { ConfirmProvider } from '@/app/components/Confirm'
import { getAdminPublicOrigin } from '@/lib/site-url'
import { Inter } from 'next/font/google'
import type { Metadata } from 'next'
import type { ReactNode } from 'react'

const siteTitle = 'Anime Episode Checker'
const siteDescription = 'Manage tracked Crunchyroll, Netflix, and Disney+ shows'

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
})

export const metadata: Metadata = {
  metadataBase: new URL(getAdminPublicOrigin()),
  title: siteTitle,
  description: siteDescription,
  openGraph: {
    type: 'website',
    siteName: siteTitle,
    title: siteTitle,
    description: siteDescription,
    url: '/',
    images: [
      { url: '/icons/og.png', width: 1200, height: 630, alt: siteTitle },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: siteTitle,
    description: siteDescription,
    images: ['/icons/og.png'],
  },
  robots: {
    index: false,
    follow: false,
  },
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [
      { url: '/icons/icon-180.png', sizes: '180x180', type: 'image/png' },
    ],
  },
  appleWebApp: {
    capable: true,
    title: siteTitle,
    statusBarStyle: 'black-translucent',
  },
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        <ToastProvider>
          <ConfirmProvider>{children}</ConfirmProvider>
        </ToastProvider>
      </body>
    </html>
  )
}
