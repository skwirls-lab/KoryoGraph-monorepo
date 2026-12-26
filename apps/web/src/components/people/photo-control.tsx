"use client";

import { Camera } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { initials } from "@koryo/ui/components/app/person-chip";
import { cn } from "@koryo/ui/lib/utils";
import { uploadToStorage } from "@/lib/direct-upload";
import { setPersonPhoto } from "@/server/actions/photos";

const SIDE = 480;

/** Center-crops to a small square JPEG, which also strips location data from phone photos. */
async function squareJpeg(file: File): Promise<File> {
  const img = await createImageBitmap(file, { imageOrientation: "from-image" });
  const side = Math.min(img.width, img.height);
  const c = document.createElement("canvas");
  c.width = c.height = SIDE;
  c.getContext("2d")?.drawImage(img, (img.width - side) / 2, (img.height - side) / 3, side, side, 0, 0, SIDE, SIDE);
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
  if (!blob) throw new Error("no image");
  return new File([blob], "photo.jpg", { type: "image/jpeg" });
}

export function Avatar({ name, photoUrl, className }: { name: string; photoUrl?: string | null; className?: string }) {
  return photoUrl
    // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived storage URL
    ? <img src={photoUrl} alt="" className={cn("shrink-0 rounded-full object-cover", className)} />
    : <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-brand-subtle font-semibold text-brand-text", className)}>{initials(name)}</span>;
}

export function PhotoControl({ personId, name, photoUrl, canEdit, className = "size-20 text-2xl" }: { personId: string; name: string; photoUrl: string | null; canEdit: boolean; className?: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  if (!canEdit) return <Avatar name={name} photoUrl={photoUrl} className={className} />;
  return (
    <label className={cn("group relative inline-flex cursor-pointer rounded-full has-focus-visible:ring-2 has-focus-visible:ring-ring", pending && "opacity-60")}>
      <Avatar name={name} photoUrl={photoUrl} className={className} />
      <span aria-hidden className="absolute -bottom-0.5 -right-0.5 inline-flex size-7 items-center justify-center rounded-full border border-default bg-surface text-fg"><Camera className="size-4" /></span>
      <input type="file" accept="image/*" capture="user" className="sr-only" aria-label={`${photoUrl ? "Change" : "Add"} photo of ${name}`} disabled={pending} onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        start(async () => {
          let small: File;
          try { small = await squareJpeg(f); } catch { return void toast.error("That photo couldn't be read. Try another."); }
          const up = await uploadToStorage(small, `photos/${personId}`, { personId });
          if ("error" in up) return void toast.error(up.error);
          const r = await setPersonPhoto(up.form);
          if (r.ok) toast.success("Photo saved"); else toast.error(r.error);
          router.refresh();
        });
      }} />
    </label>
  );
}
