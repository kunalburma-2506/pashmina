"use client";
import { adminGate } from "@/components/AdminGate";
import type { IconName } from "@/components/Icon";
import ProfilePage from "@/components/ProfilePage";
import { useAdmin } from "@/components/useAdmin";

const LINKS: { href: string; label: string; icon: IconName }[] = [
  { href: "/menu", label: "Menu and serving times", icon: "meals" },
  { href: "/people", label: "People and login codes", icon: "people" },
];

export default function AccountPage() {
  const admin = useAdmin();
  return (
    adminGate(admin, "My profile") ?? (
      <ProfilePage
        as="admin"
        supabase={admin.supabase}
        online={admin.status === "ok"}
        links={admin.alsoStudent ? [...LINKS, { href: "/", label: "Go to the student side", icon: "swap" }] : LINKS}
      />
    )
  );
}
