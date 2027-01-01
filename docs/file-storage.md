# File storage

How the server stores uploaded and received files, and how to serve them.

## What the server stores

The type an object is stored with decides what a browser does when the object's
address is opened. Uploads handled by the server, received channel media,
mirrored copies and exports go through `Uploader.putObject` or `createUpload` in
`packages/filesystem`, which set that type.

- Images (not SVG), video, audio, PDF, text, CSV, JSON, Office documents, archives
  and emails are stored with their type.
- Everything else, such as HTML, SVG, XML, scripts and unknown types, is stored as
  a plain download (`application/octet-stream`, `attachment`).
- The database keeps the declared type and name, so file parsing works as before.
  An SVG is the exception: it is recorded as a plain file, because an object
  stored as a download cannot be shown by `<img>`. An SVG taken from an address
  as a contact avatar or workspace logo is not shown; the initials are.
- Files sent in the inbox or the webchat, received from a channel or mirrored get
  `.html`, `.xml` or `.svg` in their key, so a download keeps an extension. Files
  the server fetches from an address keep their key.

The rule is in `packages/utils/src/safe-content-type.ts`.

Upload links that the builder's own pages use (`/api/presigned-upload`) and
copies (`Uploader.copyObject`) follow the same rule:

- The link is signed for the type the file is stored with, and the response
  returns it as `headers`. The page sends those headers with the `PUT`; a `PUT`
  with another `Content-Type` is refused by storage. The `File` row keeps the
  declared type.
- A copy is stored with the type the rule gives for its source, and keeps the
  source's other headers.
- An SVG chosen for a logo, an avatar or another image field is converted to a
  PNG in the browser (longest side 1024 pixels, transparent background) before it
  is uploaded, so it is stored and shown as an image. If it cannot be converted,
  the upload is refused with a message.

## What is not changed

- Files uploaded through the links the public API returns keep the type the
  client sends. A later copy of such a file follows the copy rule above.
- Files stored before this change keep the type they have.

For these, serve storage as described below.

## Recommended setup for self-hosting

1. Serve storage from its own domain and set `NEXT_PUBLIC_STORAGE_URL` to it
   (for example `https://files.example.com`).
2. Make sure no route on the app's domain, or on a custom domain that points to
   the app, still serves the bucket: remove reverse-proxy rules that forward a
   path to it, and check the S3 endpoint when signed links use the app's host.
3. Only `public/` has to be readable without a signature. If a storage domain
   serves the whole bucket (for example a CDN domain connected to it), block
   `tmp/`, `temporary-files/` and `workspaces/` there. Do this only when
   `S3_ENDPOINT` is another address: the app reads those prefixes through signed
   links to `S3_ENDPOINT`. The `publicUrl` that the import API returns points to
   `workspaces/` and stops opening; imports work as before.

Add this header to every response of the storage domain. It is required when
`/storage` stays on the app's domain:

```text
Content-Security-Policy: sandbox
```

A stored page then opens without running scripts or sending forms. Images,
video, audio, PDF files and downloads work as before.

`X-Content-Type-Options: nosniff` is optional. With it, browsers no longer show
an image or a video that was stored with a type such as `text/plain`, so check
older files before you add it.

### Caddy

```caddyfile
example.com {
    handle_path /storage/* {
        header Content-Security-Policy "sandbox"
        rewrite * /chatbotx{uri}
        reverse_proxy rustfs:9000
    }
    reverse_proxy builder:3000
}
```

`handle_path` strips `/storage`, so the rewrite puts the bucket name back in
front of the path. In both samples the domain, the host names (`rustfs`,
`builder`) and the bucket (`chatbotx`, your `S3_BUCKET`) are examples.

### nginx

```nginx
location /storage/ {
    add_header Content-Security-Policy "sandbox" always;
    proxy_pass http://rustfs:9000/chatbotx/;
}
```

`always` adds the header to error responses too. In nginx, `add_header` inside a
`location` replaces the ones from the enclosing level, so keep every header you
need in that block.

## Upgrading

The app no longer serves `/assets/*`. If the storage address
(`NEXT_PUBLIC_STORAGE_URL` or a tenant's storage address) is an `/assets` path of
the app, change it to the storage domain or to the `/storage` route first.

A page that was open before the upgrade does not send the upload headers yet. A
file with a type on the list above still uploads from it; any other file, or one
the browser gives no type, needs a reload first.
