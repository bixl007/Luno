"use client";

import { ClerkProvider } from "@clerk/nextjs";
import { dark } from "@clerk/themes";
import { usePathname } from "next/navigation";
import { ThemeProvider, useTheme } from "./ThemeProvider";
import { clerkAppearance } from "./clerkAppearance";

function ThemedClerk({ children }: { children: React.ReactNode }) {
  const { resolvedTheme } = useTheme();
  return (
    <ClerkProvider appearance={{ ...clerkAppearance, baseTheme: resolvedTheme === "dark" ? dark : undefined }}>
      {children}
    </ClerkProvider>
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  const isLab = usePathname() === "/lab"; // it has no sign-in, and loads nothing from Clerk
  return <ThemeProvider>{isLab ? children : <ThemedClerk>{children}</ThemedClerk>}</ThemeProvider>;
}
