import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "COVERT PULSE Opportunity Control",
    template: "%s | COVERT PULSE"
  },
  description: "The contractor opportunity control workspace."
};

export const viewport: Viewport = {
  themeColor: "#07131f",
  width: "device-width",
  initialScale: 1
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en-GB">
      <body>{children}</body>
    </html>
  );
}
