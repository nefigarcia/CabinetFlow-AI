import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Email preferences — CabinetFlow AI",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
