import type { Metadata } from "next";
import BackButton from "@/components/BackButton";
import Shell from "@/components/Shell";

export const metadata: Metadata = { title: "Your data in Pashmina" };

// What the app keeps about people, in plain words. Change this page when that changes.
export default function PrivacyPage() {
  return (
    <Shell title="Your data">
      <div className="plain">
        <p>Pashmina keeps only what the mess needs to cook, serve and charge your meals.</p>

        <h2>What it keeps</h2>
        <ul>
          <li>Your name, mobile number and room. The mess office adds these, or you do.</li>
          <li>What you eat (veg, egg or non-veg), if you choose to say.</li>
          <li>The meals you booked or skipped, and when the counter scanned your pass.</li>
          <li>Your wallet: top-ups, meal charges and refunds.</li>
        </ul>

        <h2>Who sees it</h2>
        <ul>
          <li>You see your own details. Other students never see them.</li>
          <li>The admins of your mess see your name, number and room, and your wallet when they help you with it. For cooking they see only how many plates are needed.</li>
          <li>Nobody else. There are no ads, and your details are never sold.</li>
        </ul>

        <h2>Paying</h2>
        <p>You pay on Razorpay&apos;s own page. Pashmina never sees your card, UPI or bank details. It only learns whether the payment went through.</p>

        <h2>Where it is</h2>
        <p>On the servers of Supabase (the data) and Vercel (the app), in Mumbai. The mess office may also keep a private backup copy.</p>
        <p>Your phone keeps a copy of your meals, passes and balance, so the app works without internet. Logging out removes it.</p>

        <h2>The camera</h2>
        <p>Only admins need it, to scan passes. The picture is read on their phone and is not saved or sent.</p>

        <h2>Changing or removing it</h2>
        <p>You can change your name, room and food under Profile. To change your number, ask the mess office. They can also remove you for good: your details, meals, wallet and login are then deleted. Until then everything stays.</p>
        <p>A backup copy can still hold them until the mess office deletes that copy.</p>

        <BackButton />
      </div>
    </Shell>
  );
}
