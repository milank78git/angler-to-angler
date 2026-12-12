/** WebKit may reject Blob writes in private or ephemeral stores. Prepare bytes before opening the IDB transaction. */
async function pack(photo) {
  return photo instanceof Blob ? { jpegBytes: await photo.arrayBuffer(), type: photo.type } : photo;
}
/** Read both formats so the transport and existing photo hashes are unchanged. */
function unpack(value) {
  return value?.jpegBytes instanceof ArrayBuffer ? new Blob([value.jpegBytes], { type: value.type }) : value;
}
/** Adapt all photo entry points together, including remote restoration and delayed cloud downloads. */
export function binaryPhotos(journal) {
  const { photo, waterPhoto, saveCatch, restoreTrip, installCloudPhoto, writeWaterPhoto, setWaterPhoto } =
    journal;
  return {
    photo: async (id) => unpack(await photo(id)),
    waterPhoto: async (id) => unpack(await waterPhoto(id)),
    saveCatch: async (record, file, original) => saveCatch(record, await pack(file), original),
    installCloudPhoto: async (record, file) => installCloudPhoto(record, await pack(file)),
    writeWaterPhoto: async (key, file, ...rest) => writeWaterPhoto(key, await pack(file), ...rest),
    setWaterPhoto: async (key, file, ...rest) => setWaterPhoto(key, await pack(file), ...rest),
    restoreTrip: async (id, document, ...rest) => {
      if (!document) return restoreTrip(id, document, ...rest);
      const catches = await Promise.all(
        document.catches.map(async (item) => ({ ...item, photo: await pack(item.photo) })),
      );
      return restoreTrip(id, { ...document, catches }, ...rest);
    },
  };
}
