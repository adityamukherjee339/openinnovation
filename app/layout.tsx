import "./globals.css";

export const metadata = {
  title: "OfflinePay — Your money, your way",
  description: "A mobile-first offline wallet experience. Pay nearby, even when the internet is unavailable.",
  applicationName: "OfflinePay",
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#102337",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}