"use client";
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@/lib/supabase/browser";

export interface StudentDetails {
  id: string;
  name: string;
  phone: string;
  room: string | null;
  food_pref: "veg" | "egg" | "nonveg" | null;
  active: boolean;
  since: string;
  hostel: string;
}
export interface AdminDetails {
  id: string;
  name: string;
  phone: string;
  job_title: string;
  head: boolean;
  since: string;
  hostel: string;
}
export interface Profile {
  student: StudentDetails | null;
  admin: AdminDetails | null;
}

const KEY = "pashmina-profile"; // forgotten on logout, like everything personal

/** My own details: the saved copy straight away, then the live one. */
export function useProfile(supabase: SupabaseClient | null, online: boolean) {
  const [profile, setProfile] = useState<Profile | null>(null);
  useEffect(() => {
    try {
      setProfile((p) => p ?? (JSON.parse(localStorage.getItem(KEY) ?? "null") as Profile | null));
    } catch {
      // ignore
    }
  }, []);
  const reload = useCallback(async () => {
    if (!supabase || !online) return;
    const { data, error } = await supabase.rpc("my_profile");
    if (error || !data) return;
    setProfile(data as Profile);
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch {
      // storage full: fine
    }
  }, [supabase, online]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { profile, reload };
}

export const firstName = (name: string | undefined) => name?.trim().split(/\s+/)[0] ?? "";
export const initials = (name: string | undefined) =>
  (name ?? "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
export const showPhone = (phone: string) => phone.replace(/^91(\d{5})(\d{5})$/, "+91 $1 $2");
