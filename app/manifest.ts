import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "OfflinePay — Offline Wallet",
    short_name: "OfflinePay",
    description: "A demo offline wallet for nearby QR payment experiences.",
    start_url: "/",
    display: "standalone",
    background_color: "#f4f7fb",
    theme_color: "#073b80",
    orientation: "portrait",
    icons: [],
  };
}