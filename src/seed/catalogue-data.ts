/**
 * Demo catalogue seed — fictional Bangladeshi neighbourhood stores and grocery
 * products used for local development, E2E verification and visual QA.
 *
 * Every store, phone number and product here is illustrative demo data (not a
 * real merchant listing). Prices are integer poisha (1 BDT = 100 poisha) and
 * imagery uses curated Unsplash URLs that are reachable from the build host.
 * The seed is idempotent: re-running it restores drift without duplicating rows.
 */

const unsplash = (photoId: string, width = 900): string =>
  `https://images.unsplash.com/photo-${photoId}?auto=format&fit=crop&w=${width}&q=75`;

export interface SeedCategory {
  name: string;
  slug: string;
  description: string;
  imageUrl: string;
  icon: string;
  sortOrder: number;
}

export interface SeedStore {
  name: string;
  slug: string;
  description: string;
  logoUrl: string | null;
  coverUrl: string;
  address: string;
  phone: string;
  openingHours: string;
}

export interface SeedProduct {
  /** Slug of the owning store in SEED_STORES. */
  store: string;
  /** Slug of the owning category in SEED_CATEGORIES. */
  category: string;
  name: string;
  slug: string;
  description: string;
  images: string[];
  unit: string;
  regularPrice: number;
  discountedPrice: number | null;
  stock: number;
  lowStockThreshold: number;
}

export const SEED_CATEGORIES: readonly SeedCategory[] = [
  {
    name: "Fresh Vegetables",
    slug: "fresh-vegetables",
    description: "Farm-fresh vegetables picked for today's kitchen.",
    imageUrl: unsplash("1566385101042-1a0aa0c1268c"),
    icon: "carrot",
    sortOrder: 1,
  },
  {
    name: "Fresh Fruits",
    slug: "fresh-fruits",
    description: "Seasonal local fruits and imported favourites.",
    imageUrl: unsplash("1519996529931-28324d5a630e"),
    icon: "apple",
    sortOrder: 2,
  },
  {
    name: "Rice, Atta & Dal",
    slug: "rice-atta-dal",
    description: "Everyday staples — aromatic rice, atta and lentils.",
    imageUrl: unsplash("1586201375761-83865001e31c"),
    icon: "wheat",
    sortOrder: 3,
  },
  {
    name: "Oil, Ghee & Spices",
    slug: "oil-ghee-spices",
    description: "Cooking oils, pure ghee and freshly ground spices.",
    imageUrl: unsplash("1596040033229-a9821ebd058d"),
    icon: "cooking-pot",
    sortOrder: 4,
  },
  {
    name: "Dairy & Eggs",
    slug: "dairy-eggs",
    description: "Milk, yogurt, butter and farm eggs.",
    imageUrl: unsplash("1550583724-b2692b85b150"),
    icon: "egg",
    sortOrder: 5,
  },
  {
    name: "Breakfast & Beverages",
    slug: "breakfast-beverages",
    description: "Bakery favourites, tea, coffee and honey.",
    imageUrl: unsplash("1509440159596-0249088772ff"),
    icon: "coffee",
    sortOrder: 6,
  },
  {
    name: "Meat, Fish & Frozen",
    slug: "meat-fish-frozen",
    description: "Fresh fish, poultry and freezer staples.",
    imageUrl: unsplash("1604503468506-a8da13d82791"),
    icon: "fish",
    sortOrder: 7,
  },
  {
    name: "Home & Personal Care",
    slug: "home-personal-care",
    description: "Cleaning supplies and daily personal care.",
    imageUrl: unsplash("1583947215259-38e31be8751f"),
    icon: "spray-can",
    sortOrder: 8,
  },
];

export const SEED_STORES: readonly SeedStore[] = [
  {
    name: "Shonali Bazar",
    slug: "shonali-bazar",
    description:
      "A family-run neighbourhood bazar in Dhanmondi known for fresh produce, everyday staples and friendly service.",
    logoUrl: null,
    coverUrl: unsplash("1578916171728-46686eac8d58", 1400),
    address: "House 27, Road 8, Dhanmondi, Dhaka 1209",
    phone: "+880 1711-000101",
    openingHours: "Daily · 8:00 AM – 10:00 PM",
  },
  {
    name: "Padma Fresh Market",
    slug: "padma-fresh-market",
    description:
      "Mohammadpur's go-to market for seasonal fruit, river fish and pantry essentials at honest prices.",
    logoUrl: null,
    coverUrl: unsplash("1542838132-92c53300491e", 1400),
    address: "12/A Tajmahal Road, Mohammadpur, Dhaka 1207",
    phone: "+880 1711-000102",
    openingHours: "Daily · 7:00 AM – 11:00 PM",
  },
  {
    name: "Meghna Daily Grocers",
    slug: "meghna-daily-grocers",
    description:
      "A dependable Uttara grocery stop for rice, spices, dairy and household care products.",
    logoUrl: null,
    coverUrl: unsplash("1604719312566-8912e9227c6a", 1400),
    address: "Sector 7, Sonargaon Road, Uttara, Dhaka 1230",
    phone: "+880 1711-000103",
    openingHours: "Saturday – Thursday · 9:00 AM – 10:00 PM",
  },
  {
    name: "Jamuna Organic Hub",
    slug: "jamuna-organic-hub",
    description:
      "Banani's curated hub for organic produce, chemical-free staples and small-batch pantry goods.",
    logoUrl: null,
    coverUrl: unsplash("1506617420156-8e4536971650", 1400),
    address: "Road 11, Banani, Dhaka 1213",
    phone: "+880 1711-000104",
    openingHours: "Daily · 8:00 AM – 9:00 PM",
  },
  {
    name: "Karnaphuli Family Store",
    slug: "karnaphuli-family-store",
    description:
      "A one-stop Mirpur family store for breakfast staples, frozen foods and personal care.",
    logoUrl: null,
    coverUrl: unsplash("1543168256-418811576931", 1400),
    address: "Mirpur 10 Circle, Dhaka 1216",
    phone: "+880 1711-000105",
    openingHours: "Daily · 9:00 AM – 10:00 PM",
  },
];

export const SEED_PRODUCTS: readonly SeedProduct[] = [
  // --- Fresh Vegetables (5) ------------------------------------------------
  {
    store: "shonali-bazar",
    category: "fresh-vegetables",
    name: "Fresh Tomatoes",
    slug: "fresh-tomatoes",
    description:
      "Firm, ripe deshi tomatoes with a bright tang — perfect for curries, bharta and fresh salads.",
    images: [unsplash("1567306226416-28f0efdc88ce"), unsplash("1566385101042-1a0aa0c1268c")],
    unit: "1 kg",
    regularPrice: 6000,
    discountedPrice: 5200,
    stock: 40,
    lowStockThreshold: 10,
  },
  {
    store: "padma-fresh-market",
    category: "fresh-vegetables",
    name: "Red Potatoes",
    slug: "red-potatoes",
    description:
      "Smooth, all-purpose red potatoes that hold their shape in curries and mash beautifully.",
    images: [unsplash("1518977676601-b53f82aba655")],
    unit: "1 kg",
    regularPrice: 4200,
    discountedPrice: null,
    stock: 80,
    lowStockThreshold: 15,
  },
  {
    store: "meghna-daily-grocers",
    category: "fresh-vegetables",
    name: "Sweet Carrots",
    slug: "sweet-carrots",
    description:
      "Crunchy orange carrots harvested this week — great for salads, halwa and vegetable curries.",
    images: [unsplash("1598170845058-32b9d6a5da37")],
    unit: "500 g",
    regularPrice: 3500,
    discountedPrice: 3000,
    stock: 30,
    lowStockThreshold: 10,
  },
  {
    store: "jamuna-organic-hub",
    category: "fresh-vegetables",
    name: "Crisp Cucumbers",
    slug: "crisp-cucumbers",
    description:
      "Cool, seedless cucumbers grown without synthetic pesticides for crisp salads and raita.",
    images: [unsplash("1447175008436-054170c2e979")],
    unit: "1 kg",
    regularPrice: 5000,
    discountedPrice: null,
    stock: 25,
    lowStockThreshold: 10,
  },
  {
    store: "shonali-bazar",
    category: "fresh-vegetables",
    name: "Green Capsicum",
    slug: "green-capsicum",
    description:
      "Glossy green capsicums with a sweet crunch for stir-fries, stuffing and chilli chicken.",
    images: [unsplash("1506617420156-8e4536971650")],
    unit: "500 g",
    regularPrice: 5500,
    discountedPrice: null,
    stock: 0,
    lowStockThreshold: 8,
  },

  // --- Fresh Fruits (5) ----------------------------------------------------
  {
    store: "shonali-bazar",
    category: "fresh-fruits",
    name: "Ripe Bananas",
    slug: "ripe-bananas",
    description:
      "Naturally ripened bananas full of energy — a handy breakfast and snack for the whole family.",
    images: [unsplash("1571771894821-ce9b6c11b08e")],
    unit: "1 dozen (12 pcs)",
    regularPrice: 7200,
    discountedPrice: 6000,
    stock: 50,
    lowStockThreshold: 12,
  },
  {
    store: "padma-fresh-market",
    category: "fresh-fruits",
    name: "Red Apples",
    slug: "red-apples",
    description:
      "Juicy, crisp red apples imported and hand-picked for a sweet, refreshing bite.",
    images: [unsplash("1560806887-1e4cd0b6cbd6"), unsplash("1579613832125-5d34a13ffe2a")],
    unit: "1 kg",
    regularPrice: 16000,
    discountedPrice: 14000,
    stock: 35,
    lowStockThreshold: 10,
  },
  {
    store: "jamuna-organic-hub",
    category: "fresh-fruits",
    name: "Himsagar Mangoes",
    slug: "himsagar-mangoes",
    description:
      "Fragrant, fibreless Himsagar mangoes — the unmistakable taste of a Bangladeshi summer.",
    images: [unsplash("1550258987-190a2d41a8ba")],
    unit: "1 kg",
    regularPrice: 12000,
    discountedPrice: 9800,
    stock: 24,
    lowStockThreshold: 8,
  },
  {
    store: "meghna-daily-grocers",
    category: "fresh-fruits",
    name: "Sweet Oranges",
    slug: "sweet-oranges",
    description:
      "Plump, vitamin-rich oranges bursting with juice — ideal for snacking and fresh juice.",
    images: [unsplash("1582515073490-39981397c445")],
    unit: "1 kg",
    regularPrice: 18000,
    discountedPrice: null,
    stock: 20,
    lowStockThreshold: 8,
  },
  {
    store: "padma-fresh-market",
    category: "fresh-fruits",
    name: "Kashmiri Apples",
    slug: "kashmiri-apples",
    description:
      "Premium Kashmiri apples with a crisp bite and delicate sweetness, packed at peak ripeness.",
    images: [unsplash("1579613832125-5d34a13ffe2a")],
    unit: "1 kg",
    regularPrice: 19000,
    discountedPrice: 16500,
    stock: 0,
    lowStockThreshold: 8,
  },

  // --- Rice, Atta & Dal (5) ------------------------------------------------
  {
    store: "shonali-bazar",
    category: "rice-atta-dal",
    name: "Miniket Rice",
    slug: "miniket-rice",
    description:
      "Everyday Miniket rice with slender grains that cook fluffy and separate in less than half an hour.",
    images: [unsplash("1586201375761-83865001e31c")],
    unit: "5 kg",
    regularPrice: 39500,
    discountedPrice: null,
    stock: 60,
    lowStockThreshold: 12,
  },
  {
    store: "meghna-daily-grocers",
    category: "rice-atta-dal",
    name: "Chinigura Aromatic Rice",
    slug: "chinigura-aromatic-rice",
    description:
      "Small-grain Chinigura rice with a rich aroma — the classic choice for polao and biryani.",
    images: [unsplash("1600788907416-456578634209")],
    unit: "5 kg",
    regularPrice: 42500,
    discountedPrice: 39900,
    stock: 40,
    lowStockThreshold: 10,
  },
  {
    store: "padma-fresh-market",
    category: "rice-atta-dal",
    name: "Masoor Dal (Red Lentils)",
    slug: "masoor-dal",
    description:
      "Clean, sorted red lentils that cook quickly into a comforting and protein-rich dal.",
    images: [unsplash("1615485290382-441e4d049cb5")],
    unit: "1 kg",
    regularPrice: 14500,
    discountedPrice: 13200,
    stock: 55,
    lowStockThreshold: 12,
  },
  {
    store: "karnaphuli-family-store",
    category: "rice-atta-dal",
    name: "Whole Wheat Atta",
    slug: "whole-wheat-atta",
    description:
      "Stone-ground whole wheat flour for soft, nutritious ruti that stays tender for hours.",
    images: [unsplash("1598373182133-52452f7691ef")],
    unit: "2 kg",
    regularPrice: 13500,
    discountedPrice: null,
    stock: 48,
    lowStockThreshold: 12,
  },
  {
    store: "jamuna-organic-hub",
    category: "rice-atta-dal",
    name: "Chickpeas (Boot)",
    slug: "chickpeas-boot",
    description:
      "Plump, unpolished chickpeas for hearty chola curries, salads and roasted snacks.",
    images: [unsplash("1596040033229-a9821ebd058d")],
    unit: "500 g",
    regularPrice: 9000,
    discountedPrice: 8000,
    stock: 34,
    lowStockThreshold: 10,
  },

  // --- Oil, Ghee & Spices (5) ----------------------------------------------
  {
    store: "shonali-bazar",
    category: "oil-ghee-spices",
    name: "Soybean Cooking Oil",
    slug: "soybean-cooking-oil",
    description:
      "Light, refined soybean oil for everyday cooking and frying, sealed for freshness.",
    images: [unsplash("1474979266404-7eaacbcd87c5")],
    unit: "2 L",
    regularPrice: 32000,
    discountedPrice: 30500,
    stock: 70,
    lowStockThreshold: 15,
  },
  {
    store: "jamuna-organic-hub",
    category: "oil-ghee-spices",
    name: "Pure Deshi Ghee",
    slug: "deshi-ghee",
    description:
      "Slow-churned deshi ghee with a nutty aroma — a spoonful elevates rice, khichuri and sweets.",
    images: [unsplash("1587049352846-4a222e784d38")],
    unit: "500 g",
    regularPrice: 52000,
    discountedPrice: 48000,
    stock: 22,
    lowStockThreshold: 8,
  },
  {
    store: "padma-fresh-market",
    category: "oil-ghee-spices",
    name: "Turmeric Powder",
    slug: "turmeric-powder",
    description:
      "Bright, aromatic turmeric ground from sun-dried deshi roots with no added colour.",
    images: [unsplash("1509358271058-acd22cc93898")],
    unit: "200 g",
    regularPrice: 9000,
    discountedPrice: null,
    stock: 45,
    lowStockThreshold: 10,
  },
  {
    store: "meghna-daily-grocers",
    category: "oil-ghee-spices",
    name: "Red Chilli Powder",
    slug: "red-chilli-powder",
    description:
      "Vibrant red chilli powder with a warm, balanced heat for curries and marinades.",
    images: [unsplash("1596040033229-a9821ebd058d")],
    unit: "200 g",
    regularPrice: 11000,
    discountedPrice: 9500,
    stock: 38,
    lowStockThreshold: 10,
  },
  {
    store: "jamuna-organic-hub",
    category: "oil-ghee-spices",
    name: "Cumin Seeds (Jeera)",
    slug: "cumin-seeds",
    description:
      "Hand-cleaned cumin seeds with a deep, earthy aroma — temper them in hot oil for instant flavour.",
    images: [unsplash("1615485290382-441e4d049cb5")],
    unit: "100 g",
    regularPrice: 8500,
    discountedPrice: null,
    stock: 30,
    lowStockThreshold: 8,
  },

  // --- Dairy & Eggs (5) ----------------------------------------------------
  {
    store: "shonali-bazar",
    category: "dairy-eggs",
    name: "Fresh Cow Milk",
    slug: "fresh-cow-milk",
    description:
      "Pasteurised cow milk from local dairy farms, chilled and bottled fresh every morning.",
    images: [unsplash("1550583724-b2692b85b150")],
    unit: "1 L",
    regularPrice: 9500,
    discountedPrice: 9000,
    stock: 42,
    lowStockThreshold: 12,
  },
  {
    store: "padma-fresh-market",
    category: "dairy-eggs",
    name: "Farm Eggs",
    slug: "farm-eggs",
    description:
      "Farm-fresh eggs with firm whites and rich yolks — ideal for breakfast and baking.",
    images: [unsplash("1582722872445-44dc5f7e3c8f")],
    unit: "12 pcs",
    regularPrice: 13500,
    discountedPrice: 12500,
    stock: 65,
    lowStockThreshold: 15,
  },
  {
    store: "meghna-daily-grocers",
    category: "dairy-eggs",
    name: "Tok Doi (Plain Yogurt)",
    slug: "tok-doi",
    description:
      "Thick, tangy set yogurt made from fresh milk — a cooling companion to rice and biryani.",
    images: [unsplash("1586190848861-99aa4a171e90")],
    unit: "500 g",
    regularPrice: 8000,
    discountedPrice: null,
    stock: 20,
    lowStockThreshold: 8,
  },
  {
    store: "karnaphuli-family-store",
    category: "dairy-eggs",
    name: "Salted Butter",
    slug: "salted-butter",
    description:
      "Creamy salted butter churned from fresh milk — smooth on toast and rich in baked treats.",
    images: [unsplash("1563636619-e9143da7973b")],
    unit: "200 g",
    regularPrice: 34000,
    discountedPrice: 31000,
    stock: 16,
    lowStockThreshold: 6,
  },
  {
    store: "jamuna-organic-hub",
    category: "dairy-eggs",
    name: "Deshi Eggs",
    slug: "deshi-eggs",
    description:
      "Free-range deshi eggs with a deep golden yolk, collected from village farms every week.",
    images: [unsplash("1506976785307-8732e854ad03")],
    unit: "6 pcs",
    regularPrice: 12000,
    discountedPrice: null,
    stock: 0,
    lowStockThreshold: 8,
  },

  // --- Breakfast & Beverages (5) -------------------------------------------
  {
    store: "shonali-bazar",
    category: "breakfast-beverages",
    name: "Sandwich Bread",
    slug: "sandwich-bread",
    description:
      "Soft, freshly baked sandwich bread sliced evenly for toast, sandwiches and French toast.",
    images: [unsplash("1509440159596-0249088772ff")],
    unit: "400 g",
    regularPrice: 6500,
    discountedPrice: 5800,
    stock: 28,
    lowStockThreshold: 10,
  },
  {
    store: "jamuna-organic-hub",
    category: "breakfast-beverages",
    name: "Butter Croissants",
    slug: "butter-croissants",
    description:
      "Flaky, golden croissants laminated with real butter and baked fresh in small batches.",
    images: [unsplash("1608198093002-ad4e005484ec")],
    unit: "4 pcs",
    regularPrice: 18000,
    discountedPrice: null,
    stock: 14,
    lowStockThreshold: 6,
  },
  {
    store: "meghna-daily-grocers",
    category: "breakfast-beverages",
    name: "Premium Tea Leaves",
    slug: "premium-tea-leaves",
    description:
      "Broken-leaf black tea from Sylhet gardens — brisk, malty and perfect with milk or lemon.",
    images: [unsplash("1544787219-7f47ccb76574")],
    unit: "400 g",
    regularPrice: 24000,
    discountedPrice: 21000,
    stock: 36,
    lowStockThreshold: 10,
  },
  {
    store: "jamuna-organic-hub",
    category: "breakfast-beverages",
    name: "Ground Coffee",
    slug: "ground-coffee",
    description:
      "Medium-roasted Arabica beans ground fresh for a smooth, chocolatey cup every morning.",
    images: [unsplash("1495474472287-4d71bcdd2085")],
    unit: "200 g",
    regularPrice: 42000,
    discountedPrice: null,
    stock: 18,
    lowStockThreshold: 6,
  },
  {
    store: "padma-fresh-market",
    category: "breakfast-beverages",
    name: "Sundarban Honey",
    slug: "sundarban-honey",
    description:
      "Raw wild-flower honey collected from Sundarban apiaries — naturally sweet and unprocessed.",
    images: [unsplash("1587049352846-4a222e784d38"), unsplash("1558642452-9d2a7deb7f62")],
    unit: "250 g",
    regularPrice: 28000,
    discountedPrice: 25500,
    stock: 12,
    lowStockThreshold: 6,
  },

  // --- Meat, Fish & Frozen (5) ---------------------------------------------
  {
    store: "shonali-bazar",
    category: "meat-fish-frozen",
    name: "Broiler Chicken (Dressed)",
    slug: "broiler-chicken",
    description:
      "Freshly dressed, hygienically cleaned broiler chicken — cut to your preference on request.",
    images: [unsplash("1604503468506-a8da13d82791")],
    unit: "1 kg",
    regularPrice: 21500,
    discountedPrice: 19900,
    stock: 20,
    lowStockThreshold: 8,
  },
  {
    store: "padma-fresh-market",
    category: "meat-fish-frozen",
    name: "Rui Fish (Fresh)",
    slug: "rui-fish",
    description:
      "Fresh rui fish from Padma basin farms, cleaned and cut into curry pieces on request.",
    images: [unsplash("1544943910-4c1dc44aab44")],
    unit: "1 kg",
    regularPrice: 36000,
    discountedPrice: null,
    stock: 15,
    lowStockThreshold: 6,
  },
  {
    store: "meghna-daily-grocers",
    category: "meat-fish-frozen",
    name: "Tilapia Fish (Fresh)",
    slug: "tilapia-fish",
    description:
      "Farm-raised tilapia with sweet, tender flesh — cleaned and ready for frying or curry.",
    images: [unsplash("1579154204601-01588f351e67")],
    unit: "1 kg",
    regularPrice: 24000,
    discountedPrice: 22000,
    stock: 0,
    lowStockThreshold: 6,
  },
  {
    store: "karnaphuli-family-store",
    category: "meat-fish-frozen",
    name: "Chicken Drumsticks",
    slug: "chicken-drumsticks",
    description:
      "Juicy bone-in drumsticks trimmed and cleaned, ready for frying, roasting or curry.",
    images: [unsplash("1585238342024-78d387f4a707")],
    unit: "500 g",
    regularPrice: 17500,
    discountedPrice: 15900,
    stock: 18,
    lowStockThreshold: 6,
  },
  {
    store: "karnaphuli-family-store",
    category: "meat-fish-frozen",
    name: "Frozen Mixed Vegetables",
    slug: "frozen-mixed-vegetables",
    description:
      "Blanched green peas, corn, carrots and beans — freezer-ready for quick stir-fries and soups.",
    images: [unsplash("1566385101042-1a0aa0c1268c")],
    unit: "400 g",
    regularPrice: 11000,
    discountedPrice: null,
    stock: 26,
    lowStockThreshold: 8,
  },

  // --- Home & Personal Care (5) --------------------------------------------
  {
    store: "shonali-bazar",
    category: "home-personal-care",
    name: "Dishwashing Liquid",
    slug: "dishwashing-liquid",
    description:
      "Powerful grease-cutting dishwashing liquid with a fresh lemon scent that rinses clean.",
    images: [unsplash("1583947215259-38e31be8751f")],
    unit: "500 ml",
    regularPrice: 14000,
    discountedPrice: 12500,
    stock: 40,
    lowStockThreshold: 10,
  },
  {
    store: "meghna-daily-grocers",
    category: "home-personal-care",
    name: "Laundry Detergent Powder",
    slug: "laundry-detergent-powder",
    description:
      "High-efficiency detergent powder that lifts tough stains and keeps colours bright.",
    images: [unsplash("1610557892470-55d9e80c0bce")],
    unit: "1 kg",
    regularPrice: 23000,
    discountedPrice: 20500,
    stock: 33,
    lowStockThreshold: 10,
  },
  {
    store: "padma-fresh-market",
    category: "home-personal-care",
    name: "Antibacterial Hand Wash",
    slug: "antibacterial-hand-wash",
    description:
      "Gentle, antibacterial hand wash that cleans thoroughly without drying your skin.",
    images: [unsplash("1585421514738-01798e348b17")],
    unit: "250 ml",
    regularPrice: 12000,
    discountedPrice: null,
    stock: 50,
    lowStockThreshold: 12,
  },
  {
    store: "karnaphuli-family-store",
    category: "home-personal-care",
    name: "Herbal Bath Soap",
    slug: "herbal-bath-soap",
    description:
      "Neem and tulsi bath soap that soothes and refreshes — a pack of three for the family.",
    images: [unsplash("1600857544200-b2f666a9a2ec")],
    unit: "3 × 100 g",
    regularPrice: 19000,
    discountedPrice: 16500,
    stock: 44,
    lowStockThreshold: 12,
  },
  {
    store: "meghna-daily-grocers",
    category: "home-personal-care",
    name: "Floor Cleaner",
    slug: "floor-cleaner",
    description:
      "Concentrated floor cleaner that removes dirt and leaves rooms with a clean floral finish.",
    images: [unsplash("1585837575652-267c041d77d4")],
    unit: "1 L",
    regularPrice: 18000,
    discountedPrice: null,
    stock: 28,
    lowStockThreshold: 8,
  },
];
