import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Verify your email — CabinetFlow AI",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
