# Department model

Naive Bayes on 505 training sentences (BUBT train split, label conflicts removed), 4,455 features, smoothing 0.05, uniform prior (5-fold CV macro-F1 0.74). Model file: 231 KB.

Test: 127 sentences of the authors' test split (0 exact copies of a training sentence were removed, so they cannot inflate the score).

## Result on the test split

| | Accuracy | Macro-F1 |
|---|---|---|
| Model, 9 specialists | 79% | 0.79 |
| Model, app department (5 + none) | 80% | 0.81 |
| Keyword rules (departments.py), app department | 56% | 0.46 |
| Backend: rules + model + keywords, app department | 79% | 0.80 |

## Per specialist (test)

| Specialist | Test sentences | Correct | Recall |
|---|---|---|---|
| Cardiologist | 9 | 8 | 89% |
| Dentist | 8 | 7 | 88% |
| ENT | 7 | 3 | 43% |
| Gynecologist | 12 | 10 | 83% |
| Medicine | 48 | 33 | 69% |
| Ophthalmologist | 14 | 12 | 86% |
| Orthopedic | 10 | 8 | 80% |
| Skin | 8 | 8 | 100% |
| Surgery | 11 | 11 | 100% |

## Confusion (rows: true, columns: predicted)

| | Cardiologist | Dentist | ENT | Gynecologist | Medicine | Ophthalmologist | Orthopedic | Skin | Surgery |
|---|---|---|---|---|---|---|---|---|---|
| Cardiologist | 8 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| Dentist | 0 | 7 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| ENT | 0 | 0 | 3 | 0 | 3 | 1 | 0 | 0 | 0 |
| Gynecologist | 0 | 0 | 0 | 10 | 1 | 0 | 0 | 0 | 1 |
| Medicine | 1 | 0 | 3 | 1 | 33 | 1 | 4 | 3 | 2 |
| Ophthalmologist | 0 | 0 | 0 | 0 | 1 | 12 | 0 | 1 | 0 |
| Orthopedic | 0 | 0 | 0 | 0 | 2 | 0 | 8 | 0 | 0 |
| Skin | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 8 | 0 |
| Surgery | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 11 |

## Mistakes (test)

- [3] আমার বোনের কয়েকদিন ধরে চোখ আর মাথা ব্যথা — true Medicine, model Skin
- [14] আমার প্রায় চার দিন ধরে অনেক কান ব্যথা। — true ENT, model Medicine
- [16] আমার নাক পুরো বন্ধ হয়ে আছে খাবারের কোনো স্বাদ পাই না — true ENT, model Medicine
- [35] আমার পা ফুলে যায় আর অনেক ব্যথা করে। — true Orthopedic, model Medicine
- [66] আমার মাসেলে অনেক ব্যথা করে, ঘুম ঠিকমত হয় না। অনেক ক্লান্ত লাগে। — true Orthopedic, model Medicine
- [200] আমার পায়ে পানি আসছে। ঠিকমত হাঁটতে পারছি না — true Medicine, model Orthopedic
- [206] আমার শরীরের কোনো অংশে কেটে গেলে সহজে রক্তক্ষরণ বন্ধ হয় না — true Medicine, model Gynecologist
- [208] আমার মা বসা অবস্থা থেকে উঠতে গেলে মাথা ঘুরে উঠে চোখে অন্ধকার দেখি — true Medicine, model Ophthalmologist
- [262] আমার মেয়ের স্তন অনেক ফুলে ফেপে আছে আর সাথে শক্ত দলার মত হয়ে আছে ব্যথাও করে — true Gynecologist, model Surgery
- [266] আমার ছেলের কপালে গোটার মত বের হয়েছে — true Medicine, model Skin
- [275] আমার মেয়ের থুতনির নিচে দুই পাশে অনেক ব্যথা করছে। ঠিকমত খেয়ে পারছে না। হা করতে পারছে না, কিছু চাপাতে গেলে ব্যথা পাচ্ছে। আর বাম পাশ ফুলে গেছে। — true Medicine, model ENT
- [297] আমার প্রচন্ড গলা ব্যথা আর গলা ভেঙ্গে গেছে। আমার কণ্ঠ অনেক কর্কশ হয়ে গিয়েছে। — true Medicine, model ENT
- [314] আমি প্রায় এক মাস আগে হাঁটুতে ব্যথা পাই কিন্তু এই ব্যথা এখনো ঠিক হচ্ছে না — true Medicine, model Orthopedic
- [325] আমার দাদু অযথা অনেক টেনশন করে আর সারাক্ষন অস্থির থাকে — true Medicine, model Cardiologist
- [326] আমার বোনের ২ মাস ধরে কণ্ঠ বদলে যাচ্ছে অনেক কর্কশ হয়ে যাচ্ছে। — true Medicine, model Skin
- [335] আমার মেয়ের মাঝে মাঝে বুকে ব্যথা হয়, শরীর দুর্বল লাগে আর সাথে মাথা ঘুরে। — true Cardiologist, model Medicine
- [360] আমার হাতে বড় গোটার মত কি যেন হয়েছে কিন্তু কোন ব্যথা নেই — true Medicine, model Surgery
- [389] কালকে থেকে আমার অনেক বেশি গাল এবং গলা ফুলে গিয়েছে — true Medicine, model Surgery
- [430] আমার আব্বুর শরীরের জয়েন্টে জয়েন্টে অনেক ব্যথা করে। — true Medicine, model Orthopedic
- [444] আমার আব্বুর বাম হাতের আর বাম পায়ের বৃদ্ধ আঙ্গুল ফুলে আছে আর অনেক ব্যথা করছে — true Medicine, model ENT
- [463] আমার বাবার শুধু কান চুল্কায় আর বেশি চুল্কালে পানি বের হতে শুরু করে — true ENT, model Ophthalmologist
- [492] আমার ছেলের সারা শরীর অনেক ব্যথা করে আর একেক সময় একেক জায়গায় ব্যথা করে। — true Medicine, model Orthopedic
- [510] আমার আম্মুর চোখ লাল হয়ে গেছে দেখলে মনে হয় রক্ত জমে আছে — true Ophthalmologist, model Medicine
- [573] আমার প্রস্রাবের নালীতে অনেক অস্বস্তি লাগে আর পিরিয়ড মাসে কয়েকবারই হয় — true Gynecologist, model Medicine
- [607] আমার মেয়ের মাত্র ১৫ বছর বয়স কিন্তু ওর এখনই দাঁত পরে যাচ্ছে — true Dentist, model Gynecologist
- [616] আমি ধুলায় গেলেই চোখ খুব চুল্কায় আর লাল হয়ে যায় — true Ophthalmologist, model Skin
- [704] আমার নাকের মাংস বেড়েছে আর বেশিরভাগ সময়ই আমার সর্দি লেগে থাকে — true ENT, model Medicine

## Limits

- 636 sentences in total, about 35-50 per specialist besides Medicine: a small model, not a diagnosis.
- All training sentences are Bangla script. Banglish works only through the normaliser's word list.
- Naive Bayes is over-confident (near 100% even when wrong), so its probability is not shown or used.
- No paediatrics label: children and pregnancy are decided by the rules first.
- Labels are the dataset authors'; a doctor has not checked them or this model.
