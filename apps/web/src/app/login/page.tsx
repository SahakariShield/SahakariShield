import { redirect } from "next/navigation";
import { DEFAULT_COOP_SLUG } from "@/lib/coops";

export default function LoginRedirectPage() {
  redirect(`/c/${DEFAULT_COOP_SLUG}`);
}
