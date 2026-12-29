// Mirrors the exact required edges and digests in pnpm-lock.yaml. The optional
// msgpackr accelerator is unnecessary for the binary RocksDB codec.
export const ROCKSDB_VERSION = "2.15.0";
export const ROCKSDB_PACKAGE = "@harperfast/rocksdb-js";
export const ROCKSDB_PACKAGES = [
  { name: ROCKSDB_PACKAGE, version: ROCKSDB_VERSION, integrity: "sha512-rWf9dGKTPzg1HNxZW/U5TcI1pWaJCmpRQZsL59Kcmg7TIKql6POz+ISUNCb/7lFXkBpz+zEmDUc9mxAfHxez2g==" },
  { name: "@harperfast/extended-iterable", version: "1.0.7", integrity: "sha512-e2q9txmNwrRWx1Ftatl5HJrayT/EmMISTHVN2kYnNjvc3Yg8ckl+bW5Y5gKTUGTmL6lzVQ2z/jKwXB0E2ZYNnw==" },
  { name: "msgpackr", version: "2.1.4", integrity: "sha512-TvP18sX5U3MXoHHSUZen/FagaNTEJObyb8OlnJcNbqN6Ux/oCwYJrHhCOzi31bItyW/Efz1IDnRDKQ23j4ZuvA==" },
  { name: "ordered-binary", version: "1.6.3", integrity: "sha512-Bc8LnA2x4ZHRQ9LjCm/NOdD3+CTQPhGNu8m7/6+ERtiB6Bb/fn7nCySwcmAC+5WCqwelpSAQgo1VX9BGpsC0tQ==" },
] as const;

export const ROCKSDB_PREBUILDS: Readonly<Record<string, string>> = {
  "darwin-arm64": "sha512-h7QX0ru5//VZdl0bhEOfB/IJuAFXuxTRB1g0b08mKGZ939ywafaIATDJKZXPkzmr4l5DVNeqVopd4MMwLmTrLQ==",
  "darwin-x64": "sha512-YP4Yuw9M1omMbHOhfK0CbIO7hwaSiCzX2DkkgMxoi6+IEBmrmQSkVt5u5caNLxv79/Yr8nTz2T5VxoTvIpVhhQ==",
  "linux-arm64-glibc": "sha512-U0OKcnQSuHwum9XTTHu/SRoASwYzbpJPoQe9C9u9j+AagZfah2X8oNE2IW8psbmVfVQ4rM4ccNbrMdC0PHXlMQ==",
  "linux-arm64-musl": "sha512-YLMUdMeWADq3LcHhupLWAbE9wjt5hZQMh2SGMDZ/vc4BsYqkMxlL2iSCbVvplOllSHe8jqwg0T8uT3pVSGnJwg==",
  "linux-x64-glibc": "sha512-7Y3W06tHj9hMiRUryoSh5OhYYlJiWT+F4zP9Y+5aaOndhQHj+rtxDaGnqBue7t1OPTW2DVhxjK/xeVIl5JRSNw==",
  "linux-x64-musl": "sha512-wUePC3tF5Gr6MzF4FGcJ5qlTZU5WojLluK02JwlaRXOTIJca+eVdWEpHAme7XPWRcAOLxe1APOWJkNdzuP7+mg==",
  "win32-arm64": "sha512-qJ6dCMYQCtrt16PbeR34ZcMrcDzc3Ngm2QYTPG1S1rcHdD7D03r/WeVDj6hDwzfKcgUBgiNoq/duLU0K21iu7A==",
  "win32-x64": "sha512-FJ6qIjuvP+rGuzgLWUcriE5b3LcZqNFqP7JXgebOBSo8sEqvRwaf+FycyYBvBK3iYZ3GV9beYS6tixQNJxrvRw==",
};
