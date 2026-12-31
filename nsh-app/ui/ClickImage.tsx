import { computed, Image, signal, View } from "nsh";
import type { ClickPreview } from "./api";
import { BRIGHT_WHITE, RADIUS, SPACE } from "./theme";

type Size = { width: number; height: number };

// Match objectFit: contain, excluding letterboxing. Zoom transforms the image and marker together.
export function markerCenter(box: Size, image: Size, marker: ClickPreview) {
  const scale = Math.min(box.width / image.width, box.height / image.height);
  return {
    x: box.width / 2 + (marker.u - 0.5) * image.width * scale,
    y: box.height / 2 + (marker.v - 0.5) * image.height * scale,
  };
}

export function ClickImage(props: {
  src: string; marker: ClickPreview; label: string; onReady?: () => void; onError?: () => void;
}) {
  const box = signal<Size | null>(null);
  const image = signal<Size | null>(null);
  const center = computed(() => {
    const b = box(), i = image();
    return b && i && b.width && b.height && i.width && i.height ? markerCenter(b, i, props.marker) : null;
  });
  const radius = SPACE.sm;
  return (
    <View style={{ width: "100%", height: "100%", pointerEvents: "none" }} onLayout={({ bounds }) => box.set(bounds.size)}>
      <Image src={props.src} accessibilityLabel={props.label} fadeDuration={0}
        onLoad={({ size }) => image.set(size)} onError={props.onError}
        style={{ width: "100%", height: "100%", objectFit: "contain" }} />
      <If when={center()}>
        {(point) => (
          <View testID="computer-click-marker" onLayout={props.onReady} style={{ position: "absolute", left: point().x - radius, top: point().y - radius,
            width: radius * 2, height: radius * 2, borderRadius: RADIUS.pill, borderWidth: 2, borderColor: BRIGHT_WHITE.paper }}>
            <View style={{ flex: 1, borderRadius: RADIUS.pill, borderWidth: 3, borderColor: BRIGHT_WHITE.danger }} />
          </View>
        )}
      </If>
    </View>
  );
}
