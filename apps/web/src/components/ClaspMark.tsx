import type { SVGProps } from "react";

// Convergent Clasp: the T3ther mark. The charcoal half follows the text color; the slate half is the
// muted text color, so the mark stays calm in every theme.
const CLASP_PATH =
  "M 444.5 333.4 L 562.9 451.9 L 621.6 512.4 L 568.9 565.6 C 559.7 574.8 549.0 584.0 542.0 594.4 L 611.1 663.1 C 624.3 655.2 636.6 639.2 647.6 627.4 L 713.0 557.0 L 768.2 494.8 L 791.9 467.1 C 802.6 450.2 809.9 433.3 813.5 413.5 C 821.2 371.7 805.1 330.9 778.3 299.3 C 746.8 262.3 710.9 231.3 667.4 208.9 C 601.6 175.0 530.0 165.8 457.1 175.0 C 427.2 178.8 398.2 190.1 370.6 201.5 C 335.1 216.2 305.6 240.8 277.0 265.5 C 255.8 283.8 238.5 307.2 222.7 330.3 L 207.2 356.3 C 195.4 389.9 215.5 430.6 253.2 434.5 C 262.9 435.5 272.1 434.2 281.3 431.0 C 291.9 427.4 300.4 418.7 307.5 410.5 L 347.9 367.1 L 376.9 336.6 C 390.7 320.7 406.1 306.2 424.1 295.0 C 447.5 280.4 474.3 273.4 501.5 270.5 C 541.3 266.4 588.4 281.5 618.6 307.6 L 667.2 356.7 L 706.8 400.3 C 711.1 410.8 705.9 423.7 695.1 427.9 C 683.4 432.4 675.6 425.1 668.1 417.6 L 627.0 374.5 C 600.1 343.4 567.1 317.9 525.0 313.5 L 493.4 314.5 C 476.5 316.3 456.6 322.3 444.5 333.4 Z";

export function ClaspMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="160 150 704 724" xmlns="http://www.w3.org/2000/svg">
      <path d={CLASP_PATH} fill="currentColor" />
      <path d={CLASP_PATH} transform="rotate(180 512 512)" className="fill-muted-foreground" />
    </svg>
  );
}
