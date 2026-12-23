# Ecommerce

When: an online shop — a catalogue, a product page or a basket where someone picks things and buys them

## Structure

- Catalogue: a short header with the shop's name, search, basket and account; a category row of four to seven words; then a grid of products — picture, name, one line (volume, weight, variant), the price and an action. A filter rail on the left at 1440 wide; the frame is fixed at that width, so no breakpoint will run, and a phone shop is a `mobile` frame of its own.
- Product page: the picture large and honest (from `assets/`), name at 36–56px, price at 24–32px, one line of what it is, the variant picker as real options with stock stated, the buy button beside the quantity, then three short blocks: what is inside, delivery, returns. Nothing above the fold competes with picture and price.
- Basket: lines of picture, name, variant, quantity stepper, line total and remove; then subtotal, delivery, total and a "Review basket" button; one reassurance line under it. An empty basket says what to do next with a way back to the catalogue.
- Checkout is quiet too: one column of fields, an order summary kept in reach, the step count, and a confirmation screen with the order number and what happens next.

## Type and tokens

- Editorial calm or loud retail are both fine — settle one direction and carry it across catalogue, product and basket. A serif display such as `font-playfair-display` or `font-fraunces` for a shop with a story, `font-unbounded` or `font-bricolage-grotesque` for a loud drop, `font-manrope`, `font-onest` or `font-rubik` for a plain catalogue — or the pair your direction names — `font-fraunces` and `font-bricolage-grotesque` are Latin only, so for Russian copy pick the others. Declare the two faces once as `--font-display` and `--font-body` in `theme.css`.
- One accent for price emphasis and the buy button; sale and low-stock marks are words with a quiet tint, never neon badges. Currency symbol, thousands separators and stock numbers are real and the same on every screen.
- Product tiles are not cards by default: picture, name, price and space, a hairline on hover. A card earns its edge only when the whole tile is the link. Prices line up right-aligned in `font-jetbrains-mono` where columns of numbers meet.

## Motion

- Hover lifts a tile a few pixels and sharpens the picture, 150–200ms ease-out; adding to the basket moves the count in the header, and a drawer that confirms uses `layout` or `AnimatePresence` from `motion/react-sync`. Everything yields under `motion-reduce:`.
- On a `mobile` kind, the buy button sits in the bottom third above `var(--safe-bottom)`, the tab bar reaches basket and account, and links between screens are `data-goto` (the guide `mobile-app` has the frame rules). The shop's home hero follows the guide `landing`.
- Empty, loading and out-of-stock states are drawn on each screen: picture-sized skeletons for tiles, "Only 2 left" as words, a disabled buy button with the reason beside it.

## Don'ts

- A grid of grey placeholder boxes as pictures, invented prices with no product copy, or a carousel that hides the product.
- Three competing accents, badges on every tile, a pop-up over the catalogue on load.
- A basket icon without a count, a quantity stepper smaller than 44×44px on mobile.

## Checklist

- The product is unmistakable on the first screen of the product page, with price and buy button in view.
- Every price has a currency and one format; every basket line can be changed or removed.
- One accent, two type faces, real pictures from `assets/` or an honest SVG composition; no clipped text at 1440 wide.
- Every control has hover, focus-visible, active and disabled states; labels and states are real copy in the user's language.
