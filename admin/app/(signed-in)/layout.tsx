import { ListTabs } from '@/app/components/ListTabs'
import { TopHeader } from '@/app/components/TopHeader'
import type { ReactNode } from 'react'

// Every signed-in page shares one header and the list tabs: the four lists,
// Release notes and MAL setup. They stay mounted while you move between
// pages, so search (and its index) isn't rebuilt on every navigation. /login
// sits outside this group and has neither.
export default function ListsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <TopHeader />
      {children}
      <ListTabs placement="bottom" />
    </>
  )
}
