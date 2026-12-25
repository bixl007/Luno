/** The line under the file button that says where attached files go. */
export function FileNote() {
  return (
    <p className="px-3 pb-2.5 text-xs text-subtle-foreground">
      Files go to the AI services that answer you.{" "}
      <a href="/privacy" target="_blank" className="rounded-sm underline underline-offset-2 hover:text-foreground">
        What happens to them
      </a>
    </p>
  );
}
