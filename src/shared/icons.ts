// Lucide icons (ISC licensed) rendered as inline SVG strings, so they work offline.
import {
  Activity, AppWindow, AudioLines, Ban, BatteryLow, Biohazard, BriefcaseMedical, CarFront, CircleCheck, Clock,
  CloudLightning, CloudRainWind, Compass, Construction, CookingPot, DoorClosed, Download, Droplet, Flame, Flashlight,
  Footprints, GlassWater, HandHeart, Hospital, House, Languages, LifeBuoy, LocateFixed, MapPin, Mic, Mountain,
  Navigation, PawPrint, Play, PlugZap, Radio, RouteOff, Share2, ShieldCheck, ShieldX, Siren, Snowflake, Soup, Square,
  Tent, ThermometerSun, Tornado, TrendingUp, TriangleExclamationPoint, Unplug, Upload, Users, UtilityPole, Volume2,
  WavesArrowUp, WavesHorizontal, Wind, Zap, ShieldQuestionMark, PersonRunning, PersonWheelchair, Megaphone, QrCode,
  RefreshCw, X, Plus, Trash, Crosshair, WifiOff, FileText, Pause, Minus, Ear, Check, Sparkles, ListChecks,
} from 'lucide';

type IconNode = [string, Record<string, string | number | undefined>][];

const REGISTRY: Record<string, IconNode> = {
  Activity, AppWindow, AudioLines, Ban, BatteryLow, Biohazard, BriefcaseMedical, CarFront, CircleCheck, Clock,
  CloudLightning, CloudRainWind, Compass, Construction, CookingPot, DoorClosed, Download, Droplet, Flame, Flashlight,
  Footprints, GlassWater, HandHeart, Hospital, House, Languages, LifeBuoy, LocateFixed, MapPin, Mic, Mountain,
  Navigation, PawPrint, Play, PlugZap, Radio, RouteOff, Share2, ShieldCheck, ShieldX, Siren, Snowflake, Soup, Square,
  Tent, ThermometerSun, Tornado, TrendingUp, TriangleExclamationPoint, Unplug, Upload, Users, UtilityPole, Volume2,
  WavesArrowUp, WavesHorizontal, Wind, Zap, ShieldQuestionMark, PersonRunning, PersonWheelchair, Megaphone, QrCode,
  RefreshCw, X, Plus, Trash, Crosshair, WifiOff, FileText, Pause, Minus, Ear, Check, Sparkles, ListChecks,
} as unknown as Record<string, IconNode>;

export function hasIcon(name: string): boolean {
  return name in REGISTRY;
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Inline SVG markup for a Lucide icon. Decorative by default (aria-hidden). */
export function icon(name: string, size = 24, cls = ''): string {
  const node = REGISTRY[name] ?? REGISTRY.TriangleExclamationPoint;
  const children = node
    .map(([tag, attrs]) => {
      const a = Object.entries(attrs)
        .filter(([k, v]) => k !== 'key' && v !== undefined)
        .map(([k, v]) => `${k}="${esc(String(v))}"`)
        .join(' ');
      return `<${tag} ${a}/>`;
    })
    .join('');
  return `<svg class="icon ${cls}" xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${children}</svg>`;
}
