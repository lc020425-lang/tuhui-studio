import { PLATFORM_ICON } from '../../branding';

/** Original 图绘 mark, cropped from the supplied artwork; the light tile works in both themes. */
export function BrandLogo({ size = 36, className = '', alt = '' }: { size?: number; className?: string; alt?: string }) {
  return <img src={PLATFORM_ICON} alt={alt} width={size} height={size} draggable={false}
    className={`block shrink-0 rounded-lg object-contain ${className}`} style={{ width: size, height: size }} />;
}
