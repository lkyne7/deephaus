"use client";

import { m, useReducedMotion } from "motion/react";
import { motionTokens } from "@/lib/motion";

/** Scroll-triggered fade-up, used to stage landing sections as they enter the viewport. */
export function Reveal({
  children,
  className,
  style,
  delay = 0,
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  delay?: number;
}) {
  const reducedMotion = useReducedMotion();

  // The same element with or without reduced motion: the server cannot know
  // the visitor's setting, and a different element here would leave the
  // server's hidden starting style in place. With reduced motion the section
  // is shown at once (landing.css) and nothing animates.
  return (
    <m.div
      className={className ? `lp-reveal ${className}` : "lp-reveal"}
      style={style}
      initial={{ opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -60px 0px" }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.5, ease: [...motionTokens.easeOut], delay }}
    >
      {children}
    </m.div>
  );
}
