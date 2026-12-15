import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4",
  { variants: {
    variant: { default: "border border-primary bg-primary text-primary-foreground shadow-[0_1px_2px_#183b3710] hover:bg-primary/90", outline: "border border-input bg-card text-foreground hover:bg-muted" },
    size: { default: "h-10 px-4", sm: "h-8 px-3" },
  }, defaultVariants: { variant: "default", size: "default" } },
);

function Button({ className, variant, size, asChild = false, loading = false, disabled, children, ...props }: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean; loading?: boolean }) {
  if (asChild) {
    return <Slot data-slot="button" data-variant={variant ?? "default"} className={cn(buttonVariants({ variant, size, className }))} {...props}>{children}</Slot>;
  }
  return (
    <button
      data-slot="button"
      data-variant={variant ?? "default"}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    >
      {loading && <Loader2 aria-hidden="true" className="animate-spin" />}
      {children}
    </button>
  );
}

export { Button, buttonVariants };
