import Link from "next/link";
import styles from "./site-logo.module.css";

export function SiteLogo() {
  return (
    <Link href="/" aria-label="ICAAN home" className={styles.logo}>
      <span>iCAAN</span>
      <span className={styles.purpose}>Air map</span>
    </Link>
  );
}
