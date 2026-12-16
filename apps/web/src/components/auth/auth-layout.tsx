import "./auth.css";
import Link from "next/link";
import type { ReactNode } from "react";
import { BrandLockup } from "@/components/brand-mark";
import { ScenePhoto } from "@/components/landing/scene-photo";
import { StudyDeck } from "@/components/landing/study-deck";
import { ThemeToggle } from "@/components/theme-provider";

export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <main className="dh-auth">
      <div className="dh-auth__left">
        <div className="dh-auth__top">
          <Link href="/" className="dh-auth__brand dk-mark-hover">
            <BrandLockup markSize={26} motion="intro" />
          </Link>
          <ThemeToggle />
        </div>
        <div className="dh-auth__form">
          <h1>{title}</h1>
          <p className="dh-auth__sub">{subtitle}</p>
          {children}
        </div>
      </div>
      <aside className="dh-auth__right">
        <ScenePhoto name="dusk" />
        <StudyDeck />
      </aside>
    </main>
  );
}
