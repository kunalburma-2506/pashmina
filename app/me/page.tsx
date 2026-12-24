"use client";
import { useEffect, useState } from "react";
import type { IconName } from "@/components/Icon";
import ProfilePage from "@/components/ProfilePage";
import { loadIdentity } from "@/components/session";
import { studentGate } from "@/components/StudentGate";
import { useStudent } from "@/components/useStudent";

const LINKS: { href: string; label: string; icon: IconName }[] = [
  { href: "/pass", label: "Today's passes", icon: "qr" },
  { href: "/loom", label: "Plan my week", icon: "week" },
  { href: "/history", label: "Booking history", icon: "history" },
  { href: "/privacy", label: "Your data and privacy", icon: "key" },
];

export default function MyProfilePage() {
  const student = useStudent();
  const [alsoAdmin, setAlsoAdmin] = useState(false);
  useEffect(() => setAlsoAdmin(!!loadIdentity()?.manager), [student.checked]);
  return (
    studentGate(student, "My profile") ?? (
      <ProfilePage
        as="student"
        supabase={student.supabase}
        online={!!student.studentId && !student.offline}
        links={alsoAdmin ? [...LINKS, { href: "/manager", label: "Go to the admin side", icon: "swap" }] : LINKS}
      />
    )
  );
}
