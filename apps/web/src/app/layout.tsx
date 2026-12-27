import type { Metadata } from "next";
import { Noto_Sans_Devanagari } from "next/font/google";
import "./globals.css";
import { LanguageProvider } from "@/lib/i18n";
import PortalHeader from "@/components/PortalHeader";

const devanagari = Noto_Sans_Devanagari({
  subsets: ["devanagari", "latin"],
  weight: ["400", "500", "600", "700", "800"],
});

export const metadata: Metadata = {
  title: "SahakariShield — प्रमाणित सहकारी पारदर्शिता",
  description:
    "Non-custodial compliance, tamper-evident audit ledger & depositor transparency for Nepali cooperatives",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ne" className="notranslate" translate="no">
      <body
        className={`${devanagari.className} bg-[#F8F5EE] text-stone-900 antialiased`}
      >
        <LanguageProvider>
          <PortalHeader />
          <main>{children}</main>
        </LanguageProvider>
      </body>
    </html>
  );
}
