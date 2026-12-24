"use client";
import { useRouter } from "next/navigation";

/** Back to where the person came from, or to the start if they opened this page directly. */
export default function BackButton() {
  const router = useRouter();
  return (
    <button type="button" className="soft wide" style={{ marginTop: 28 }} onClick={() => (window.history.length > 1 ? router.back() : router.replace("/"))}>
      Go back
    </button>
  );
}
