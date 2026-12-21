import { type Bounds, rotatePointClockwise } from "../../domain/geometry/primitives";
import type { ImageCropV3, ImageElementV3, PointV1 } from "../../domain/schema/public";
import type { EditorChromeViewport } from "../embeds/active-editor/layout/editor-chrome-viewport";
import type { SceneCamera } from "../../rendering/scene/types";
import { applyImageCrop } from "../../domain/images/image-crop";
import { calculateElementBounds } from "../../domain/geometry/bounds";
import { measureElementBox } from "../embeds/active-editor/layout/element-content-box";

const TARGET_SIZE = 44;
const CHROME_GAP = 8;
// Keep adjacent targets apart even after subpixel rounding in the host.
const HIT_GAP = 2;

function clampPosition(value: number, start: number, end: number): number {
  return Math.max(start, Math.min(value, end));
}

/** One cached host measurement serves every pointer sample until layout changes. */
export class ImageCropLayout {
  #bounds: ReturnType<typeof measureElementBox>["contentBox"];
  #viewport: Bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  #camera: SceneCamera = { x: 0, zoom: 1 };
  #offset = { x: 0, y: 0 };
  #panelSize = { width: 96, height: 48 };
  readonly #cos: number;
  readonly #sin: number;

  public constructor(
    private readonly container: HTMLElement,
    private readonly image: ImageElementV3,
    private readonly chromeHost: HTMLElement,
    private readonly panel: HTMLElement,
    private readonly readViewport?: EditorChromeViewport["read"],
  ) {
    const angle = (image.rotation * Math.PI) / 180;
    this.#cos = Math.cos(angle);
    this.#sin = Math.sin(angle);
    this.#bounds = measureElementBox(container).contentBox;
    this.#measureViewport();
    this.#measurePanel();
  }

  public measure(): void {
    this.#bounds = measureElementBox(this.container).contentBox;
    this.#measureViewport();
    this.#measurePanel();
  }

  #measurePanel(): void {
    const width = this.panel.offsetWidth;
    const height = this.panel.offsetHeight;
    if (width > 0 && height > 0) {
      this.#panelSize = { width: Math.max(width, height), height: Math.min(width, height) };
    }
  }

  #measureViewport(): void {
    const box = this.#bounds;
    const host =
      this.chromeHost === this.container ? box : measureElementBox(this.chromeHost).contentBox;
    this.#offset = { x: box.left - host.left, y: box.top - host.top };
    const viewport = this.readViewport?.() ?? host;
    this.#viewport = {
      minX: Math.max(host.left, viewport.left) - box.left,
      minY: Math.max(host.top, viewport.top) - box.top,
      maxX: Math.min(host.right, box.right, viewport.right) - box.left,
      maxY: Math.min(host.bottom, box.bottom, viewport.bottom) - box.top,
    };
  }

  public setCamera(camera: SceneCamera): void {
    this.#camera = camera;
  }

  public sourcePoint = (event: Pick<PointerEvent, "clientX" | "clientY">): PointV1 => {
    const { image } = this;
    const point = rotatePointClockwise(
      {
        x: (event.clientX - this.#bounds.left) / this.#camera.zoom - this.#camera.x,
        y: (event.clientY - this.#bounds.top) / this.#camera.zoom,
      },
      image.pivot,
      -image.rotation,
    );
    return {
      x: image.crop.x + ((point.x - image.x) * image.crop.width) / image.width,
      y: image.crop.y + ((point.y - image.y) * image.crop.height) / image.height,
    };
  };

  public update(crop: ImageCropV3, outline: HTMLElement): void {
    const image = applyImageCrop(this.image, crop);
    const { x, zoom } = this.#camera;
    const origin = rotatePointClockwise(image, image.pivot, image.rotation);
    const width = image.width * zoom;
    const height = image.height * zoom;
    const transform = `${this.#translation((origin.x + x) * zoom, origin.y * zoom)} rotate(${image.rotation}deg)`;
    outline.style.transform = transform;
    outline.style.width = `${width}px`;
    outline.style.height = `${height}px`;
    const bounds = calculateElementBounds(image);
    const projected = {
      minX: (bounds.minX + x) * zoom,
      minY: bounds.minY * zoom,
      maxX: (bounds.maxX + x) * zoom,
      maxY: bounds.maxY * zoom,
    };
    const panel = this.#preferredPanel(this.#placeTargets(projected, width, height, outline));
    this.panel.style.transform = this.#translation(panel.minX, panel.minY);
  }

  #translation(x: number, y: number): string {
    return `translate(${x + this.#offset.x}px, ${y + this.#offset.y}px)`;
  }

  #placeTargets(crop: Bounds, width: number, height: number, outline: HTMLElement): Bounds {
    // Short sides tuck the corner marks into the middle row. Leave the marks directly
    // draggable and reserve extra space beside them for moving the crop.
    const short = height < TARGET_SIZE * 2;
    const compact = short && width < TARGET_SIZE * 3;
    const half = TARGET_SIZE / 2;
    const reachX = Math.min(short ? -2 : half, width / 2 - half) - HIT_GAP;
    // Keep a clear square to the left of the marks, contiguous with the crop interior.
    const leftReach = compact ? -TARGET_SIZE - CHROME_GAP : reachX;
    const extension = compact ? width / 2 - leftReach - half - HIT_GAP : 0;
    const reachY = Math.min(half, height / 2 - half) - HIT_GAP;
    outline.style.setProperty("--inkbook-crop-move-extension", `${extension}px`);
    outline.style.setProperty("--inkbook-crop-reach-left", `${leftReach}px`);
    outline.style.setProperty("--inkbook-crop-reach-x", `${reachX}px`);
    outline.style.setProperty("--inkbook-crop-reach-y", `${reachY}px`);
    const x =
      (TARGET_SIZE - reachX) * Math.abs(this.#cos) + (TARGET_SIZE - reachY) * Math.abs(this.#sin);
    const y =
      (TARGET_SIZE - reachX) * Math.abs(this.#sin) + (TARGET_SIZE - reachY) * Math.abs(this.#cos);
    const extraX = (leftReach - reachX) * this.#cos;
    const extraY = (leftReach - reachX) * this.#sin;
    const minX = crop.minX - x + Math.min(0, extraX);
    const maxX = crop.maxX + x + Math.max(0, extraX);
    const minY = crop.minY - y + Math.min(0, extraY);
    const maxY = crop.maxY + y + Math.max(0, extraY);
    const viewport = this.#viewport;
    const dx = fitTargets(minX, maxX, viewport.minX, viewport.maxX);
    const dy = fitTargets(minY, maxY, viewport.minY, viewport.maxY);
    outline.style.setProperty("--inkbook-crop-shift-x", `${dx * this.#cos + dy * this.#sin}px`);
    outline.style.setProperty("--inkbook-crop-shift-y", `${dy * this.#cos - dx * this.#sin}px`);
    return {
      minX: minX + dx,
      maxX: maxX + dx,
      minY: minY + dy,
      maxY: maxY + dy,
    };
  }

  #preferredPanel(targets: Bounds) {
    const { width, height } = this.#panelSize;
    const viewport = this.#viewport;
    const minimumTop = viewport.minY + CHROME_GAP;
    const maximumTop = viewport.maxY - height - CHROME_GAP;
    const above = targets.minY - height - 2;
    const below = targets.maxY + 2;
    const right = targets.maxX + CHROME_GAP;
    const left = targets.minX - CHROME_GAP - height;
    const side =
      above < minimumTop &&
      below > maximumTop &&
      (right + height <= viewport.maxX || left >= viewport.minX);
    this.panel.classList.toggle("inkbook-image-crop-actions-side", side);
    if (side) {
      return {
        minX: right + height <= viewport.maxX ? right : left,
        minY: clampPosition(
          (targets.minY + targets.maxY - width) / 2,
          minimumTop,
          viewport.maxY - width - CHROME_GAP,
        ),
      };
    }
    return {
      minX: clampPosition(
        (targets.minX + targets.maxX - width) / 2,
        viewport.minX + CHROME_GAP,
        viewport.maxX - width - CHROME_GAP,
      ),
      minY: clampPosition(
        above < minimumTop && below <= maximumTop ? below : above,
        minimumTop,
        maximumTop,
      ),
    };
  }
}

function fitTargets(start: number, end: number, min: number, max: number): number {
  return end - start <= max - min ? clampPosition(0, min - start, max - end) : 0;
}
