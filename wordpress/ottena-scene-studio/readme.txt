=== Ottena Scene Studio ===
Requires at least: 6.2
Requires PHP: 7.4
Stable tag: see the plugin header

Recreates WooCommerce product photos in new garden scenes with Nano Banana Pro, in batches, and puts the
ones you approve on your products. The old images are kept in the media library and can be put back.

== Installing ==

1. Plugins, Add New Plugin, Upload Plugin: choose ottena-scene-studio-x.y.z.zip, then Activate.
   To update, upload the newer zip the same way and choose "Replace current with uploaded".
2. Settings, Scene Studio: paste your Gemini API key and save. The page then shows which models the key
   can use, and checks your server's PHP limits.
3. Products, Scene Studio opens the studio.

== Using it ==

* Products: click photos to choose them, or tick a product to choose all its photos (or only its main
  image: your choice in the panel). Write a scene description; with "A different garden for each product"
  on, write a variation for each product. Make new photos runs the products one after another, through the
  same studio as in AI Studio. Keep the tab open while it runs.
* Every photo is stored on your site the moment it's done. If the tab closes or crashes, the next visit
  offers to resume the products not yet done.
* Review: each of the product's images as it is now, with the new photo beside it. Choose Keep current or
  Use new (and which version, and "As photographed" or "Wider, no crop"), tick any image to take off the
  product, then Save. Edit images on Products opens any product here, new photos or not.
* Restore previous images puts the product's images back as they were before its last change.

== What it changes ==

* Replacing puts the new image in the same place: main image, gallery position, and any variation using it.
* Taking an image off unlinks it from the product. If that was the main image, the first gallery image
  becomes the main image.
* Nothing is deleted: images replaced or taken off stay in the media library, and new photos you don't use
  are kept there too. The only thing ever deleted is a new photo awaiting review, when you choose Delete.
* New photos awaiting review are hidden from the media library until you save them or keep them.

== Server load ==

* Google's answers stream through untouched: PHP never decodes the large images, so it uses almost no
  CPU or memory for them.
* Settings, Scene Studio, "Requests to Google at once" (default 2) caps how many run at once across the
  whole site, whatever the number of tabs or batches. The rest wait their turn in the browser.
* If the tab is closed, the server drops the request to Google within about 10 seconds.
* New photos get only the two sizes Review shows; the shop's other sizes are made when you approve one,
  so discarded photos never cost thumbnails.

== Key and privacy ==

The key stays on your server. The studio's requests to Google go through WordPress, which adds the key.
To keep it out of the database, add this to wp-config.php instead:
define('OTTENA_SCENE_STUDIO_GEMINI_KEY', 'your key');

The background-removal model runs in your browser and loads from jsDelivr and Hugging Face.
