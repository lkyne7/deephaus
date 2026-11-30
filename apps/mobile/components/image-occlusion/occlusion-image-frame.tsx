import { useEffect, useState, type ReactNode } from "react";
import { Image, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";

/** Width and height of a picture fitted into the available width and a height cap. */
export type FrameSize = { width: number; height: number };

const FALLBACK_ASPECT = 4 / 3;

export function fitFrame(availableWidth: number, maxHeight: number, aspect: number): FrameSize {
  if (availableWidth <= 0) return { width: 0, height: 0 };
  const width = Math.min(availableWidth, maxHeight * aspect);
  return { width, height: width / aspect };
}

/**
 * A picture drawn at its own aspect ratio, as large as the width and height cap
 * allow, with `children` laid over it in the same box. Masks are stored as
 * fractions of the picture, so the overlay must match the picture exactly
 * (a `contain` image in a fixed box would leave bars the masks don't know about).
 */
export function OcclusionImageFrame({
  uri,
  maxHeight,
  style,
  frameStyle,
  accessibilityLabel,
  children,
}: {
  uri: string;
  maxHeight: number;
  style?: StyleProp<ViewStyle>;
  frameStyle?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  children: (size: FrameSize) => ReactNode;
}) {
  const [availableWidth, setAvailableWidth] = useState(0);
  const [aspect, setAspect] = useState<number | null>(null);

  useEffect(() => {
    setAspect(null);
  }, [uri]);

  const size = fitFrame(availableWidth, maxHeight, aspect ?? FALLBACK_ASPECT);

  return (
    <View
      style={[{ width: "100%", alignItems: "center" }, style]}
      onLayout={(event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        if (width > 0 && Math.abs(width - availableWidth) > 0.5) setAvailableWidth(width);
      }}
    >
      {size.width > 0 ? (
        <View style={[{ width: size.width, height: size.height }, frameStyle]}>
          <Image
            source={{ uri }}
            style={{ width: size.width, height: size.height }}
            resizeMode="contain"
            accessibilityLabel={accessibilityLabel}
            accessibilityIgnoresInvertColors
            onLoad={({ nativeEvent }) => {
              const { width, height } = nativeEvent.source;
              if (width > 0 && height > 0) setAspect(width / height);
            }}
          />
          {children(size)}
        </View>
      ) : null}
    </View>
  );
}
