import type { Metadata, Viewport } from "next";
import { Gowun_Batang } from "next/font/google";
import "./globals.css";

// Korean glyphs come via unicode-range slices, so skip the latin-only preload.
const batang = Gowun_Batang({
  weight: "400",
  variable: "--font-batang",
  preload: false,
});

export const metadata: Metadata = {
  title: "tabacco",
  description: "도서관에서 몰래 한 대. 피우는 척만 하는 담배.",
};

export const viewport: Viewport = {
  themeColor: "#0b0908",
  colorScheme: "dark",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className={batang.variable}>
      <body>{children}</body>
    </html>
  );
}
