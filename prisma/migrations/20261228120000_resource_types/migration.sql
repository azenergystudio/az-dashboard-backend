-- Resource types: each one gets its own dashboard card and page.
CREATE TABLE "ResourceType" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "keyword" TEXT NOT NULL,
    "units" JSONB NOT NULL,
    "aggregation" TEXT NOT NULL DEFAULT 'SUM',
    "description" TEXT,
    "icon" TEXT NOT NULL DEFAULT 'Gauge',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isBuiltIn" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ResourceType_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ResourceType_key_key" ON "ResourceType"("key");

INSERT INTO "ResourceType" ("id","key","name","unit","keyword","units","aggregation","description","icon","sortOrder","isBuiltIn","updatedAt") VALUES
 ('rt_water','water','Water','m³','water','{"l":0.001,"ltr":0.001,"litre":0.001,"liter":0.001,"litres":0.001,"liters":0.001,"m3":1,"m³":1,"kl":1,"gal":0.0037854}','SUM','Water use from water meters (parameters named "Water …" in L or m³).','Droplets',10,true,CURRENT_TIMESTAMP),
 ('rt_waste','waste','Waste','kg','waste','{"kg":1,"g":0.001,"t":1000,"tonne":1000,"tonnes":1000}','SUM','Waste from waste meters / logs (parameters named "Waste …" in kg or t).','Trash2',30,true,CURRENT_TIMESTAMP);
