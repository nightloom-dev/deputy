/** What stands in the compartment, for a wide window and for a phone. */
import { Vector4 } from 'three';

export type Shape = 'wide' | 'tall';

const LEFT = new Vector4(1e6, 1e6 + 1, 1e6, 1e6 + 1);
const RIGHT = new Vector4(-1e6, -1e6 + 1, -1e6, -1e6 + 1);
const STILL = new Vector4(-1e6, -1e6 + 1, 1e6, 1e6 + 1);

/** Under a warm lamp the eye still sees the card as mint; so does the picture. */
const MINT = (k: number): [number, number, number] => [k * 0.92, k, k * 1.28];

/** Dark things in daylight: the morning may be bright, rosewood stays rosewood. */
const WOOD: [number, number, number] = [0.50, 0.48, 0.46];
const TABLE: [number, number, number] = [0.27, 0.28, 0.29];
const CLOTH: [number, number, number] = [0.62, 0.62, 0.62];

export interface Plan {
  /** Centre x, centre height, half width, half height of the clear glass; corner. */
  pane: [number, number, number, number];
  corner: number;
  frost: number;
  /** Each thing: which way it goes when the window is wider than the picture, how strongly our lamp shows on it, and how much of the daylight it gives back. `bare` is the table where the card lies, painted without it. */
  parts: [string, Vector4, number | [number, number, number], byDay?: [number, number, number]][];
  /** Our lamp's reflection in the glass: how strong, and how far above the middle of the pane. */
  mirror: [number, number];
  /** x, height, depth, half width of the steam. */
  steam: [number, number, number, number];
}

export const PLANS: Record<Shape, Plan> = {
  wide: {
    pane: [0, 2.4845, 0.5785, 0.3085], corner: 0.04, frost: 0.085, mirror: [1, 0.222],
    parts: [['frame', new Vector4(240, 640, 800, 1200), 0.60, WOOD], ['table', new Vector4(680, 850, 850, 1000), 0.62, TABLE], ['bare', LEFT, 0.62, TABLE], ['book', RIGHT, 0.75, CLOTH], ['tea', LEFT, 1.15], ['card', LEFT, MINT(0.62)]],
    steam: [-0.088, 2.236, -0.957, 0.052],
  },
  tall: {
    pane: [0, 2.573, 0.240, 0.409], corner: 0.03, frost: 0.036, mirror: [0.7, 0.168],
    parts: [['frame', new Vector4(70, 150, 240, 320), 0.40, WOOD], ['table', STILL, 0.50, TABLE], ['bare', STILL, 0.50, TABLE], ['tea', STILL, 1.0], ['card', STILL, MINT(0.60)]],
    steam: [0.050, 2.236, -0.930, 0.046],
  },
};
