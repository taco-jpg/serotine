/** A sheet of paper with the file's own extension, so a PDF and a GPX never look alike. */
export function FileTile({ name, mime = "" }: { name: string; mime?: string }) {
  const extension = (/\.([\p{L}\p{N}]{1,5})$/u.exec(name)?.[1] || (/^[\w-]+\/([\w]{1,5})$/.exec(mime)?.[1] ?? "file")).slice(0, 4)
  return <span aria-hidden="true" className="file-tile">
    <svg viewBox="0 0 34 42" strokeWidth="1"><path d="M6 .5h15.8L33.5 12.2V36a5.5 5.5 0 0 1-5.5 5.5H6A5.5 5.5 0 0 1 .5 36V6A5.5 5.5 0 0 1 6 .5Z" /><path d="M21.8.5 33.5 12.2h-8.2a3.5 3.5 0 0 1-3.5-3.5Z" /></svg>
    <span>{extension}</span>
  </span>
}
