# Kelola

Aplikasi untuk memantau beberapa outlet atau usaha UMKM dari satu akun pemilik. Panel pemilik menampilkan penjualan, target pendapatan bulanan, laba rugi kotor, pelanggan, promo, katalog dengan HPP, akun karyawan, notifikasi, dan absensi setiap outlet. Panel karyawan menyediakan kasir dengan struk cetak serta absensi masuk dan pulang untuk outlet tempat akunnya dibuat. Antarmuka claymorphism memakai React, GSAP dan ScrollTrigger, Motion, serta Lenis.

## Menjalankan aplikasi

Gunakan Node.js 24 atau lebih baru dari direktori repositori. Salin `.env.example` ke `.env`, lalu isi `OWNER_USERNAME` dan `OWNER_PASSWORD` (12–128 karakter) untuk pembuatan akun pemilik awal.

```sh
npm ci
npm run dev
```

Buka aplikasi di port 5173 dan masuk menggunakan akun pemilik atau akun karyawan yang dibuat oleh pemilik.

```sh
npm test
npm run build
npm start
```

`npm start` menyajikan build dan API dari satu alamat. `PORT` dan `DB_PATH` dapat diubah di lingkungan proses atau di berkas `.env` lokal. Gunakan database yang sama untuk mempertahankan data antar-restart.

## Deploy di Vercel

Gunakan root repositori, preset Vite, dan Node.js 24. Konfigurasi `vercel.json` menyajikan build dari `dist` dan meneruskan `/api/*` ke satu Vercel Function. Setelah deploy, buka `/api/session` pada domain proyek untuk memeriksa bahwa API mengembalikan JSON.

## Menyimpan data di Neon pada Vercel

1. Dari Neon, buka proyek dan salin **pooled connection string**. Jika proyek baru diklaim, salin koneksi yang muncul setelah klaim.
2. Di Vercel, buka **Settings → Environment Variables** pada proyek Kelola. Simpan koneksi sebagai `DATABASE_URL` untuk lingkungan yang akan dipakai, lalu tambahkan `OWNER_USERNAME` dan `OWNER_PASSWORD`. Nama pengguna memakai 3–40 huruf, angka, titik, garis bawah, atau tanda hubung. Kata sandi memakai 12–128 karakter.
3. Redeploy aplikasi. API membuat tabel yang diperlukan saat koneksi pertama. Masuk dengan akun pemilik yang diatur pada deployment pertama, lalu atur outlet dan akun karyawan.

Setelan pemilik dipakai saat menyiapkan basis data kosong. Nama pengguna awal juga menjadi pemeriksa pembayaran bawaan, kecuali diubah melalui `BILLING_ADMIN_USERNAME`.

## Akun Clerk dan langganan

1. Hubungkan instance **Production** Clerk ke proyek Vercel Kelola atau atur `CLERK_PUBLISHABLE_KEY` dan `CLERK_SECRET_KEY` di Vercel. Integrasi Vercel juga dapat memasang kunci publik sebagai `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` atau `VITE_CLERK_PUBLISHABLE_KEY`. Atur domain Kelola pada instance Clerk. Untuk domain yang berbeda, isi `CLERK_ALLOWED_ORIGINS` dengan origin lengkap yang dipisahkan koma. [Integrasi Clerk untuk Vercel](https://vercel.com/marketplace/clerk)
2. Simpan payload QRIS statis rekening langganan sebagai `SUBSCRIPTION_QRIS_PAYLOAD`. Kelola membuat QR sebesar Rp100.000 untuk tiap tagihan. Pemilik mengisi nomor referensi setelah membayar.
3. Masuk dengan akun pemeriksa pembayaran dan buka **Verifikasi pembayaran**. Cocokkan merchant, nominal, waktu, dan referensi pengajuan dengan dana masuk di GoPay Merchant, lalu setujui atau tolak. Persetujuan mengaktifkan paket penuh selama satu bulan kalender dari akhir akses berjalan atau dari tanggal persetujuan jika akses sudah berakhir.

Pemilik baru mendapat uji coba lima hari dengan satu outlet, kasir, dan absensi. Paket penuh membuka beberapa outlet, ekspor laporan, CRM, promo, dan QRIS dinamis kasir. Saat masa akses berakhir, pemilik dapat membuka **Langganan** untuk memperpanjang. Ruang kerja lama mendapat akses penuh dan pemiliknya dapat memilih **Akun → Hubungkan akun Clerk** saat sudah masuk. Karyawan memakai akun yang dibuat pemilik.

## Menyiapkan outlet

1. Untuk instalasi lokal, salin `.env.example` ke `.env`, lalu buat akun pemilik awal dengan `OWNER_USERNAME` dan `OWNER_PASSWORD` sepanjang 12–128 karakter. Jalankan aplikasi dengan HTTPS untuk penggunaan di perangkat karyawan, dan atur `COOKIE_SECURE=1` saat HTTPS tersedia. Browser juga mengizinkan kamera dan lokasi pada localhost untuk pengembangan.
2. Masuk sebagai pemilik. Gunakan **Semua outlet → Tambah outlet** untuk membuat usaha atau cabang baru. Pemilih outlet di navigasi menentukan ruang kerja untuk penjualan, karyawan, absensi, dan produk. Koneksi database pertama setelah pembaruan memindahkan pengaturan usaha lama ke outlet pertama. Data historis otomatis dikaitkan ke outlet tersebut.
3. Untuk **QRIS statis**, masukkan payload QRIS merchant dalam rupiah atau unggah gambar PNG, JPG, atau WebP untuk membacanya. Pembeli memasukkan nominal di aplikasi pembayaran. Kasir menandai lunas setelah melihat dana masuk di aplikasi merchant. Pemilik mendapat notifikasi konfirmasi kasir.
4. Untuk **QRIS dinamis**, simpan QRIS statis merchant outlet. Paket penuh menyiapkan QR dengan nominal pesanan dan kasir mengonfirmasi dana masuk. Ruang kerja awal dapat memakai Midtrans Core API melalui `MIDTRANS_SERVER_KEY` dan `MIDTRANS_PRODUCTION`. Tambahkan path `/api/payments/midtrans/notification` pada URL notifikasi Midtrans agar Kelola dapat memeriksa status dan mencatat pembayaran. [Dokumentasi Midtrans Core API untuk QRIS](https://docs.midtrans.com/reference/qris)

Di **Pengaturan outlet**, masukkan alamat di **Cari berdasarkan alamat** dan pilih hasilnya untuk memasang pin. Pencarian alamat menggunakan Photon dengan data OpenStreetMap. Pin juga bisa dipasang dan digeser pada peta atau diambil lewat **Gunakan lokasi saya**. Setelah pin sesuai, atur radius absensi. Saat absen, karyawan mengikuti instruksi kedip dan senyum, mengambil selfie bertanda waktu WIB, dan mengirim lokasi perangkat. Bingkai kamera dan selfie berbentuk potret di HP. Browser memproses gerakan wajah secara lokal. Server menyimpan selfie akhir, hasil verifikasi gerakan, waktu, dan lokasi serta memeriksa masa berlaku tantangan satu kali. Pemilik dapat meninjau selfie dan pin lokasi di **Absensi**.

Di **Ringkasan**, pilih bulan dan klik **Atur target**. Pencapaian dihitung dari transaksi lunas pada bulan itu. Di **Produk**, masukkan biaya komponen per unit dan Kelola menjumlahkannya menjadi HPP. Di **Laba rugi**, lihat pendapatan setelah diskon dikurangi HPP yang tersimpan saat transaksi dicatat. Laporan menandai transaksi yang belum memiliki HPP lengkap. Di **Penjualan → Ekspor laporan**, pilih CSV, PDF, atau Excel untuk filter dan outlet yang sedang aktif.

Di **Promo**, pemilik menentukan potongan persentase atau rupiah serta waktu mulai dan berakhir dalam WIB. Kasir menerapkan satu promo aktif yang memberi potongan terbesar pada keranjang. Saat checkout, kasir mengisi nama pelanggan dan dapat menambahkan nomor telepon. Pemilik melihat data tersebut di **Pelanggan**. Pembelian dengan nomor yang sama tercatat di satu kontak dalam outlet. Entri tanpa nomor dicatat per transaksi. Setelah transaksi lunas, **Cetak struk** membuka pengaturan cetak browser dengan rincian barang, harga asli, diskon jika berlaku, dan total bayar.

## Stok dan shift kasir

- Di **Produk → Stok**, pemilik mengisi stok awal dan batas minimum untuk tiap produk di outlet yang dipilih. Formulir yang sama mencatat barang masuk, koreksi jumlah fisik, dan perubahan batas minimum. **Perlu restok** menampilkan produk aktif yang stok tersedianya sudah mencapai batas minimum atau habis.
- Pesanan baru menahan stok saat menunggu pembayaran. Stok fisik berkurang saat transaksi lunas. Transaksi gagal atau pembatalan melepas stok yang ditahan. Untuk QRIS merchant yang belum dibayar, kasir bisa membatalkan dari **Riwayat kasir** setelah memastikan dana belum masuk. Pelacakan berlaku untuk transaksi yang dibuat sesudah stok awal diisi.
- Di **Kasir → Buka kas**, karyawan memasukkan saldo awal sebelum menerima pembayaran. Saat memilih **Tutup kas**, karyawan mencatat uang tunai di laci. Kelola membandingkan jumlah ini dengan saldo awal ditambah penjualan tunai setelah kembalian. Pemilik melihat rekap per outlet di **Shift kasir**. QRIS ditampilkan terpisah dan pembayaran yang selesai belakangan tetap ditambahkan pada shift asal.

Simpan database di volume persisten. Tanggal, posisi, dan selfie absensi mengikuti kebijakan privasi tempat kerja. Aplikasi ini belum menangani pengembalian dana dari gateway.

[Model MediaPipe Face Landmarker](https://developers.google.com/mediapipe/solutions/vision/face_landmarker)
[QRIS Dinamis](https://github.com/verssache/qris-dinamis)
