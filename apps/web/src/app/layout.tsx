import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: "Neuron | Training intelligence workspace",
  description: "A private, evidence-led workspace for activities, training, recovery context, and device data.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
