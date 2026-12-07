import { BookOpen, BriefcaseBusiness, Code, Star, UserRound } from "lucide-react";
import type { ProfileColor, UserProfile } from "../lib/api";

// What the sidebar's profile switcher shows; managing profiles (ProfileManager) loads when opened.
export const palette: Record<ProfileColor, string> = {
  slate: "#64748b", blue: "#2563eb", green: "#15803d", purple: "#7e22ce", rose: "#be185d", amber: "#a16207",
};
export const avatarIcons = { person: UserRound, work: BriefcaseBusiness, book: BookOpen, code: Code, star: Star };
export type ProfilePane = "manage" | "pick" | "add" | { edit: UserProfile } | { archive: UserProfile } | { delete: UserProfile } | { token: UserProfile };

export function profileDestination(profile: UserProfile) {
  const url = new URL(profile.url);
  if (profile.id === "personal") url.searchParams.set("profiles", "switch");
  return url.href;
}

export function ProfileIcon({ profile, small = false }: { profile: UserProfile; small?: boolean }) {
  const initials = Array.from(profile.name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase()).slice(0, 2);
  const Icon = profile.avatar && profile.avatar !== "initials" ? avatarIcons[profile.avatar] : undefined;
  return <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full font-semibold text-white ${small ? "size-6 text-[10px]" : "size-11"}`}
    style={{ backgroundColor: palette[profile.color ?? "slate"] }}>{Icon ? <Icon size={small ? 13 : 21} /> : initials}</span>;
}
